-- Phase 2, part 1 of 2: members can pay with reward points. A new enum value has to be committed
-- before anything uses it, so it lives in its own migration.
alter type public.pay_method add value if not exists 'points';
