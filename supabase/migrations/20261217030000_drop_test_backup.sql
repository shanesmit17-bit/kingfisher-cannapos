-- Removes the 14 Dec test-data backup (POPIA: no leftover test personal data). Shane approved on 16 Dec.
-- Safe to run anywhere: does nothing where the schema does not exist.
drop schema if exists backup_20261214 cascade;
