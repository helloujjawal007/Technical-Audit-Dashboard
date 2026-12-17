-- Ensure users can permanently delete their own audit history rows
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'seo_audits'
      AND policyname = 'Users can delete own seo_audits'
  ) THEN
    CREATE POLICY "Users can delete own seo_audits"
      ON public.seo_audits
      FOR DELETE
      USING (auth.uid() = user_id);
  END IF;
END $$;
