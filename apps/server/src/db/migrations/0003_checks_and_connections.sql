CREATE TABLE "oauth_clients" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_codes" (
	"hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"connection_id" uuid
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connections_user" ON "connections" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "tokens" ADD CONSTRAINT "tokens_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "groups_one_open" ON "groups" USING btree ("host_id") WHERE "groups"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "tokens_connection" ON "tokens" USING btree ("connection_id");--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_quantity" CHECK ("cart_items"."quantity" between 1 and 50);--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_diet" CHECK ("carts"."extra_diet" in ('nonveg', 'eggetarian', 'veg', 'jain'));--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_allergens" CHECK ("carts"."extra_allergens" <@ array['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish']::text[]);--> statement-breakpoint
ALTER TABLE "confirmations" ADD CONSTRAINT "confirmations_numbers" CHECK ("confirmations"."total" > 0 and "confirmations"."expires_at" > "confirmations"."created_at");--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_veg_type" CHECK ("dishes"."veg_type" in ('veg', 'egg', 'nonveg'));--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_allergens" CHECK ("dishes"."allergens" <@ array['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish']::text[]);--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_numbers" CHECK ("dishes"."spice_level" between 0 and 5 and "dishes"."price" > 0 and "dishes"."prep_minutes" > 0 and "dishes"."rating" between 0 and 5);--> statement-breakpoint
ALTER TABLE "guests" ADD CONSTRAINT "guests_diet" CHECK ("guests"."diet" in ('nonveg', 'eggetarian', 'veg', 'jain'));--> statement-breakpoint
ALTER TABLE "guests" ADD CONSTRAINT "guests_allergens" CHECK ("guests"."allergens" <@ array['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish']::text[]);--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_numbers" CHECK ("order_items"."quantity" > 0 and "order_items"."unit_price" > 0);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_numbers" CHECK ("orders"."total" > 0 and "orders"."eta_minutes" > 0);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_diet" CHECK ("profiles"."diet" in ('nonveg', 'eggetarian', 'veg', 'jain'));--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_allergens" CHECK ("profiles"."allergens" <@ array['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish']::text[]);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_budget" CHECK ("profiles"."budget" >= 0);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_place" CHECK ("profiles"."lat" between -90 and 90 and "profiles"."lng" between -180 and 180);--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_rating" CHECK ("restaurants"."rating" between 0 and 5);--> statement-breakpoint
ALTER TABLE "tokens" ADD CONSTRAINT "tokens_kind" CHECK ("tokens"."kind" in ('session', 'mcp', 'eval', 'refresh'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase" CHECK ("users"."email" = lower("users"."email"));