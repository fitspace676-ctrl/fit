-- When the member left. Filled by the desk's card check-out; NULL for every earlier
-- visit and for gyms that record entries only.
ALTER TABLE "check_ins" ADD COLUMN "checkedOutAt" TIMESTAMP(3);
