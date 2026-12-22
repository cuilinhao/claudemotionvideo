-- 仅对旧库执行一次。历史任务、版本及旧版 Worker 的新增记录均沿用 Opus 5.5。
ALTER TABLE jobs ADD COLUMN model TEXT NOT NULL DEFAULT 'claude-opus-5-5';
ALTER TABLE versions ADD COLUMN model TEXT NOT NULL DEFAULT 'claude-opus-5-5';
