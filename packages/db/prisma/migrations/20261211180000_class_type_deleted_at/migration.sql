-- A class type staff deleted. The row stays so the classes already held keep
-- their name and capacity in reports; nothing lists or schedules it any more.
ALTER TABLE "class_types" ADD COLUMN "deletedAt" TIMESTAMP(3);
