ALTER TABLE "carts" ADD COLUMN "said_diet" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "said_allergens" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "said_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_said_diet" CHECK ("carts"."said_diet" in ('nonveg', 'eggetarian', 'veg', 'jain'));--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_said_allergens" CHECK ("carts"."said_allergens" <@ array['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish']::text[]);