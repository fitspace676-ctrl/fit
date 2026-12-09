-- Built-in payment methods are labelled in the viewer's language on read, so a
-- built-in row the gym has not renamed stores no name. Touches only the
-- "gym_payment_methods" table added by 20261209120000; "payments" is unchanged.

-- AlterTable
ALTER TABLE "gym_payment_methods" ALTER COLUMN "name" DROP NOT NULL;

-- A built-in row still carrying the label it was materialised with (in either
-- launch language) was never renamed: drop the baked-in text so it translates.
UPDATE "gym_payment_methods"
SET "name" = NULL
WHERE "isSystem"
  AND (
    ("kind" = 'CASH' AND "name" IN ('Cash', 'ნაღდი ფული'))
    OR ("kind" = 'CARD' AND "name" IN ('Card', 'ბარათი'))
    OR ("kind" = 'BANK_TRANSFER' AND "name" IN ('Bank transfer', 'საბანკო გადარიცხვა'))
    OR ("kind" = 'MEMBER_ACCOUNT' AND "name" IN ('Member account', 'წევრის ანგარიში'))
  );

UPDATE "gym_payment_methods"
SET "description" = NULL
WHERE "isSystem"
  AND (
    ("kind" = 'CASH' AND "description" IN ('Received at the desk', 'მიღებულია სალაროში'))
    OR ("kind" = 'CARD' AND "description" IN ('Card terminal', 'საბანკო ტერმინალი'))
    OR ("kind" = 'BANK_TRANSFER' AND "description" IN ('Transfer to the gym account', 'დარბაზის ანგარიშზე გადარიცხვა'))
    OR ("kind" = 'MEMBER_ACCOUNT' AND "description" IN ('Charged to the member account', 'შიდა ბალანსზე ჩამოწერა'))
  );
