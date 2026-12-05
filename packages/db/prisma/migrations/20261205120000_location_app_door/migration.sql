ALTER TYPE "CheckInMethod" ADD VALUE 'APP_DOOR';

ALTER TABLE "locations"
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "appDoorRadiusMeters" INTEGER NOT NULL DEFAULT 100,
  ADD CONSTRAINT "locations_latitude_bounds" CHECK ("latitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "locations_longitude_bounds" CHECK ("longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "locations_app_door_radius_bounds" CHECK ("appDoorRadiusMeters" BETWEEN 10 AND 500);
