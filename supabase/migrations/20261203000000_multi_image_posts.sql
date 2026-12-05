-- Support multi-image posts (carousels / multi-photo albums) across campaigns and scheduling.
alter table public.posts add column if not exists media_asset_ids uuid[] not null default '{}';

update public.posts
set media_asset_ids = array[media_asset_id]
where media_asset_id is not null and cardinality(media_asset_ids) = 0;

create or replace function public.create_campaign(owner_id uuid, campaign jsonb, variants jsonb, destinations jsonb)
returns public.posts language plpgsql set search_path = public as $$
declare
  saved posts;
  single_asset_id uuid := nullif(campaign->>'media_asset_id', '')::uuid;
  asset_ids uuid[] := '{}';
  primary_asset_id uuid;
  campaign_id uuid := (campaign->>'id')::uuid;
  initial_status post_status := (campaign->>'status')::post_status;
  occurrence timestamptz;
  occurrence_id uuid;
begin
  if jsonb_typeof(campaign->'media_asset_ids') = 'array' and jsonb_array_length(campaign->'media_asset_ids') > 0 then
    select array_agg(value::uuid order by ordinality)
      into asset_ids
      from jsonb_array_elements_text(campaign->'media_asset_ids') with ordinality;
  elsif single_asset_id is not null then
    asset_ids := array[single_asset_id];
  end if;

  if cardinality(asset_ids) > 10 then
    raise exception 'A post can include at most 10 media assets';
  end if;

  if cardinality(asset_ids) > 0 and exists (
    select 1 from unnest(asset_ids) as req(id)
    where not exists (
      select 1 from media_assets m where m.id = req.id and m.user_id = owner_id
    )
  ) then
    raise exception 'Media asset unavailable';
  end if;

  primary_asset_id := case when cardinality(asset_ids) > 0 then asset_ids[1] else null end;

  if coalesce((campaign->>'replace_draft')::boolean, false) then
    delete from posts where id = campaign_id and user_id = owner_id and status = 'draft';
  end if;

  insert into posts (id, user_id, media_asset_id, media_asset_ids, title, raw_prompt, publishing_mode, status, scheduled_for, target_platforms)
  values (
    campaign_id, owner_id, primary_asset_id, asset_ids, campaign->>'title', campaign->>'raw_prompt',
    (campaign->>'publishing_mode')::publishing_mode, initial_status,
    (campaign->>'scheduled_for')::timestamptz,
    array(select value::social_platform from jsonb_array_elements_text(campaign->'target_platforms'))
  )
  on conflict (id) do nothing returning * into saved;

  if not found then
    select * into saved from posts where id = campaign_id and user_id = owner_id;
    if not found then raise exception 'Post unavailable'; end if;
    return saved;
  end if;

  insert into post_variants (post_id, platform, caption, title, hashtags, keywords, youtube_privacy, alt_text, call_to_action, language, tone, is_approved)
  select saved.id, v.platform, v.caption, v.title, v.hashtags, coalesce(v.keywords,'{}'), v.youtube_privacy, v.alt_text, v.call_to_action, v.language, v.tone,
    saved.publishing_mode = 'automatic'
  from jsonb_to_recordset(variants) as v(platform social_platform, caption text, title text,
    hashtags text[], keywords text[], youtube_privacy text, alt_text text, call_to_action text, language text, tone text);

  insert into post_targets (post_id, social_account_id, platform, status)
  select saved.id, a.id, a.platform, initial_status
  from jsonb_to_recordset(destinations) as d(id uuid)
  join social_accounts a on a.id = d.id and a.user_id = owner_id and a.status = 'active';

  if initial_status <> 'draft' and exists (
    select 1 from unnest(saved.target_platforms) as selected(platform)
    where not exists (select 1 from post_targets t where t.post_id = saved.id and t.platform = selected.platform)
  ) then
    raise exception 'Connect an active account for every selected platform';
  end if;

  if initial_status in ('scheduled', 'approved') then
    insert into publishing_jobs (post_id, user_id, run_at, idempotency_key)
    values (saved.id, owner_id, coalesce(saved.scheduled_for, now()), 'campaign:' || saved.id);
  end if;

  if initial_status = 'scheduled' and jsonb_array_length(coalesce(campaign->'recurrences','[]')) > 0 then
    update posts set series_id = saved.id where id = saved.id returning * into saved;
    for occurrence in select value::timestamptz from jsonb_array_elements_text(campaign->'recurrences') loop
      insert into posts (user_id,media_asset_id,media_asset_ids,title,raw_prompt,publishing_mode,status,scheduled_for,target_platforms,series_id)
      values (owner_id,primary_asset_id,asset_ids,saved.title,saved.raw_prompt,saved.publishing_mode,'scheduled',occurrence,
        saved.target_platforms,saved.id) returning id into occurrence_id;
      insert into post_variants (post_id,platform,caption,title,hashtags,keywords,youtube_privacy,alt_text,call_to_action,language,tone,is_approved)
      select occurrence_id,platform,caption,title,hashtags,keywords,youtube_privacy,alt_text,call_to_action,language,tone,is_approved
        from post_variants where post_id = saved.id;
      insert into post_targets (post_id,social_account_id,platform,status)
      select occurrence_id,social_account_id,platform,'scheduled' from post_targets where post_id = saved.id;
      insert into publishing_jobs (post_id,user_id,run_at,idempotency_key)
      values (occurrence_id,owner_id,occurrence,'campaign:' || occurrence_id);
    end loop;
  end if;

  return saved;
end;
$$;

-- Recover stale running publishing jobs when a serverless handler is interrupted, and let users retry cleanly.
create or replace function public.requeue_stale_campaign_job(owner_id uuid, campaign_id uuid)
returns boolean language plpgsql set search_path = public as $$
declare
  post_row posts;
begin
  select * into post_row from posts where id = campaign_id and user_id = owner_id for update;
  if not found then return false; end if;

  -- Cancel stuck running jobs older than 90 seconds
  update publishing_jobs
  set status = 'failed', last_error = 'Previous dispatch did not finish', updated_at = now()
  where post_id = campaign_id and user_id = owner_id and status = 'running' and updated_at < now() - interval '90 seconds';

  if exists (select 1 from publishing_jobs where post_id = campaign_id and status in ('queued', 'running')) then
    return false;
  end if;

  if post_row.status in ('publishing', 'failed') then
    update post_targets
    set status = 'approved', error_message = null, updated_at = now()
    where post_id = campaign_id and external_post_id is null and status in ('publishing', 'failed', 'reauthorization_required');

    if exists (select 1 from post_targets where post_id = campaign_id and status = 'approved') then
      update posts set status = 'approved', updated_at = now() where id = campaign_id;
      insert into publishing_jobs (post_id, user_id, run_at, idempotency_key)
      values (campaign_id, owner_id, now(), 'campaign:' || gen_random_uuid());
      return true;
    end if;
  end if;

  return false;
end;
$$;

revoke execute on function public.requeue_stale_campaign_job(uuid, uuid) from public, anon, authenticated;
grant execute on function public.requeue_stale_campaign_job(uuid, uuid) to service_role;
