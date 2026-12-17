-- Speed up seo_audits history, type filtering, and status polling queries
CREATE INDEX IF NOT EXISTS idx_seo_audits_user_created
  ON public.seo_audits (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_seo_audits_user_type_created
  ON public.seo_audits (user_id, audit_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_seo_audits_active_status
  ON public.seo_audits (status)
  WHERE status IN ('pending', 'running');
