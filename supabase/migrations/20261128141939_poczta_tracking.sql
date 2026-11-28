create schema poczta_prezentowa;

revoke all on schema poczta_prezentowa from public, anon, authenticated;
grant usage on schema poczta_prezentowa to service_role;

create table poczta_prezentowa.rounds (
  id uuid primary key default gen_random_uuid(),
  organizer_hash text not null unique,
  is_legacy boolean not null,
  created_at timestamptz not null default now()
);

create table poczta_prezentowa.participants (
  round_id uuid not null references poczta_prezentowa.rounds(id) on delete cascade,
  position integer not null check (position between 1 and 80),
  name text not null check (char_length(name) between 1 and 60),
  recipient text,
  invite_hash text,
  participant_hash text unique,
  claimed_at timestamptz,
  opened_at timestamptz,
  primary key (round_id, position),
  unique (round_id, name),
  unique (round_id, recipient),
  check (recipient is null or (name <> recipient and invite_hash is not null)),
  check ((participant_hash is null) = (claimed_at is null))
);

create unique index participant_invite_idx on poczta_prezentowa.participants(invite_hash)
  where recipient is not null;
create index legacy_invite_idx on poczta_prezentowa.participants(invite_hash)
  where recipient is null and invite_hash is not null;

alter table poczta_prezentowa.rounds enable row level security;
alter table poczta_prezentowa.participants enable row level security;
revoke all on all tables in schema poczta_prezentowa from public, anon, authenticated;
grant select, insert on poczta_prezentowa.rounds to service_role;
grant select, insert, update on poczta_prezentowa.participants to service_role;

create function public.poczta_tracking_v1(p_action text, p_body jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token text := p_body ->> 'token';
  v_token_hash text;
  v_secret text;
  v_people jsonb;
  v_names text[];
  v_recipients text[];
  v_round_id uuid;
  v_result jsonb;
begin
  if v_token is null or v_token !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  if p_action = 'legacy_open' then
    update poczta_prezentowa.participants
    set opened_at = statement_timestamp()
    where recipient is null and invite_hash = v_token and opened_at is null;
    return 'true'::jsonb;
  end if;

  v_token_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  if p_action in ('create', 'import') then
    v_people := p_body -> 'people';
    if jsonb_typeof(v_people) is distinct from 'array' then
      return null;
    end if;
    if jsonb_array_length(v_people) not between 2 and 80 then
      return null;
    end if;
    if exists (
      select 1
      from jsonb_array_elements(v_people) as person(item)
      where jsonb_typeof(item -> 'name') is distinct from 'string'
        or char_length(item ->> 'name') not between 1 and 60
        or btrim(item ->> 'name') <> item ->> 'name'
        or (item ->> 'name') ~ '[[:cntrl:]]'
        or (p_action = 'create' and item ->> 'hash' is null)
        or (item ->> 'hash') !~ '^[0-9a-f]{64}$'
    ) then
      return null;
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_people) as person(item)
      group by lower(item ->> 'name') having count(*) > 1
    ) or exists (
      select 1 from jsonb_array_elements(v_people) as person(item)
      where item ->> 'hash' is not null
      group by item ->> 'hash' having count(*) > 1
    ) then
      return null;
    end if;

    insert into poczta_prezentowa.rounds (organizer_hash, is_legacy)
    values (v_token_hash, p_action = 'import')
    on conflict (organizer_hash) do nothing
    returning id into v_round_id;
    if v_round_id is null then
      -- A retry with the same organizer token keeps the original assignments.
      return 'true'::jsonb;
    end if;

    if p_action = 'create' then
      select array_agg(item ->> 'name' order by position) into v_names
      from jsonb_array_elements(v_people) with ordinality as person(item, position);
      -- Rejection sampling gives each valid full assignment the same chance.
      loop
        select array_agg(name order by gen_random_uuid()) into v_recipients
        from unnest(v_names) as person(name);
        exit when not exists (
          select 1 from generate_subscripts(v_names, 1) as participant(i)
          where v_names[i] = v_recipients[i]
        );
      end loop;
    end if;

    insert into poczta_prezentowa.participants (round_id, position, name, recipient, invite_hash, opened_at)
    select v_round_id, position, item ->> 'name', v_recipients[position::integer], item ->> 'hash',
           case when p_action = 'import' and item ->> 'hash' is null then statement_timestamp() end
    from jsonb_array_elements(v_people) with ordinality as person(item, position);
    return 'true'::jsonb;
  end if;

  if p_action = 'progress' then
    select jsonb_build_object(
      'legacy', r.is_legacy,
      'people', jsonb_agg(jsonb_build_object(
        'position', p.position, 'name', p.name, 'status',
        case
          when p.invite_hash is null then 'recorded'
          when p.opened_at is not null then 'opened'
          when p.claimed_at is not null then 'accepted'
          else 'waiting'
        end
      ) order by p.position)
    ) into v_result
    from poczta_prezentowa.rounds r
    join poczta_prezentowa.participants p on p.round_id = r.id
    where r.organizer_hash = v_token_hash
    group by r.id;
    return v_result;
  end if;

  if p_action = 'invite' then
    select jsonb_build_object('name', name, 'claimed', claimed_at is not null) into v_result
    from poczta_prezentowa.participants
    where invite_hash = v_token_hash and recipient is not null;
    return v_result;
  end if;

  if p_action = 'claim' then
    v_secret := p_body ->> 'secret';
    if v_secret is null or v_secret !~ '^[0-9a-f]{64}$' or v_secret = v_token then
      return null;
    end if;
    v_secret := encode(sha256(convert_to('poczta-koperta-v1:' || v_secret, 'UTF8')), 'hex');
    update poczta_prezentowa.participants
    set participant_hash = v_secret, claimed_at = coalesce(claimed_at, statement_timestamp())
    where invite_hash = v_token_hash and recipient is not null
      and (participant_hash is null or participant_hash = v_secret)
    returning jsonb_build_object('name', name) into v_result;
    return v_result;
  end if;

  v_secret := encode(sha256(convert_to('poczta-koperta-v1:' || v_token, 'UTF8')), 'hex');
  if p_action = 'participant' then
    select jsonb_build_object('name', name) into v_result
    from poczta_prezentowa.participants where participant_hash = v_secret;
    return v_result;
  end if;

  if p_action = 'reveal' then
    update poczta_prezentowa.participants
    set opened_at = coalesce(opened_at, statement_timestamp())
    where participant_hash = v_secret
    returning jsonb_build_object('recipient', recipient) into v_result;
    return v_result;
  end if;

  return null;
end;
$$;

revoke execute on function public.poczta_tracking_v1(text, jsonb) from public, anon, authenticated;
grant execute on function public.poczta_tracking_v1(text, jsonb) to service_role;
