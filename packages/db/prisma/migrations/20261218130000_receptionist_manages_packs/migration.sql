-- Receptionists now run the trainers' session packs (`package:write`) by default:
-- create, edit, take off sale, and move the day a member's pack lapses.
--
-- A gym that has saved its roles matrix stores the RECEPTIONIST grants as an
-- explicit list that predates the new default. Append the capability once to the
-- stored lists that lack it; the owner can untick it again in the roles screen.
UPDATE "gyms"
SET "settings" = jsonb_set(
  "settings"::jsonb,
  '{permissions,RECEPTIONIST,grants}',
  ("settings"::jsonb -> 'permissions' -> 'RECEPTIONIST' -> 'grants') || '["package:write"]'::jsonb
)
WHERE jsonb_typeof("settings"::jsonb -> 'permissions' -> 'RECEPTIONIST' -> 'grants') = 'array'
  AND NOT (("settings"::jsonb -> 'permissions' -> 'RECEPTIONIST' -> 'grants') @> '["package:write"]'::jsonb);
