CREATE TABLE `transport_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`po_id` text NOT NULL,
	`distributor_id` text NOT NULL,
	`transporter_id` text NOT NULL,
	`status` text DEFAULT 'REQUESTED' NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`vehicle_no` text NOT NULL,
	`driver_name` text NOT NULL,
	`driver_phone` text NOT NULL,
	`pickup_date` text NOT NULL,
	`note` text,
	`reject_reason` text,
	`decided_at` integer,
	`cancelled_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`po_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`distributor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transporter_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "transport_requests_status_chk" CHECK("transport_requests"."status" IN ('REQUESTED','ACCEPTED','REJECTED','CANCELLED')),
	CONSTRAINT "transport_requests_parties_chk" CHECK("transport_requests"."transporter_id" <> "transport_requests"."distributor_id"),
	CONSTRAINT "transport_requests_vehicle_chk" CHECK(length("transport_requests"."vehicle_no") BETWEEN 4 AND 12 AND "transport_requests"."vehicle_no" NOT GLOB '*[^A-Z0-9]*'),
	CONSTRAINT "transport_requests_driver_chk" CHECK(length(trim("transport_requests"."driver_name")) BETWEEN 2 AND 80),
	CONSTRAINT "transport_requests_phone_chk" CHECK(length("transport_requests"."driver_phone") = 10 AND "transport_requests"."driver_phone" GLOB '[6-9]*' AND "transport_requests"."driver_phone" NOT GLOB '*[^0-9]*'),
	CONSTRAINT "transport_requests_pickup_chk" CHECK("transport_requests"."pickup_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "transport_requests_note_chk" CHECK("transport_requests"."note" IS NULL OR length("transport_requests"."note") <= 300),
	CONSTRAINT "transport_requests_reject_chk" CHECK(("transport_requests"."status" <> 'REJECTED' OR length(trim(coalesce("transport_requests"."reject_reason", ''))) > 0) AND ("transport_requests"."reject_reason" IS NULL OR length("transport_requests"."reject_reason") <= 300))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transport_requests_po_open_uq` ON `transport_requests` (`po_id`) WHERE "transport_requests"."status" IN ('REQUESTED','ACCEPTED');--> statement-breakpoint
CREATE INDEX `transport_requests_po_idx` ON `transport_requests` (`po_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `transport_requests_transporter_idx` ON `transport_requests` (`transporter_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `transport_requests_distributor_idx` ON `transport_requests` (`distributor_id`,`status`,`created_at`);--> statement-breakpoint
-- NOTE: the PRAGMA foreign_keys lines are no-ops inside the migrate transaction; the libsql client itself disables FKs for migrate().
-- scripts/migrate.ts runs PRAGMA foreign_key_check afterwards.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text NOT NULL,
	`status` text NOT NULL,
	`name` text NOT NULL,
	`business_name` text,
	`phone` text,
	`city` text,
	`created_at` integer NOT NULL,
	CONSTRAINT "users_role_chk" CHECK("__new_users"."role" IN ('CUSTOMER','DISTRIBUTOR','PROVIDER','ADMIN','TRANSPORTER')),
	CONSTRAINT "users_status_chk" CHECK("__new_users"."status" IN ('PENDING','ACTIVE','REJECTED'))
);
--> statement-breakpoint
INSERT INTO `__new_users`("id", "email", "password_hash", "role", "status", "name", "business_name", "phone", "city", "created_at") SELECT "id", "email", "password_hash", "role", "status", "name", "business_name", "phone", "city", "created_at" FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
ALTER TABLE `dispatches` ADD `transport_request_id` text REFERENCES transport_requests(id);--> statement-breakpoint
CREATE UNIQUE INDEX `dispatches_transport_request_uq` ON `dispatches` (`transport_request_id`);