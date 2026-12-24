-- Connections saved before the admin's sign-in to the tenant was checked can't be
-- trusted to name the right tenant. Admins connect again (nothing else is lost).
DELETE FROM "identity_connections";
