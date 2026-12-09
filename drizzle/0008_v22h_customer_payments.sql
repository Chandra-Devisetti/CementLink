CREATE TABLE `customer_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_invoice_id` text NOT NULL,
	`customer_id` text NOT NULL,
	`distributor_id` text NOT NULL,
	`amount_paise` integer NOT NULL,
	`paid_on` text NOT NULL,
	`mode` text NOT NULL,
	`reference` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`customer_invoice_id`) REFERENCES `customer_invoices`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`distributor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "customer_payments_amount_chk" CHECK("customer_payments"."amount_paise" > 0),
	CONSTRAINT "customer_payments_mode_chk" CHECK("customer_payments"."mode" IN ('CASH','UPI','NEFT','RTGS','IMPS','CHEQUE','OTHER'))
);
--> statement-breakpoint
CREATE INDEX `customer_payments_invoice_idx` ON `customer_payments` (`customer_invoice_id`);--> statement-breakpoint
CREATE INDEX `customer_payments_customer_idx` ON `customer_payments` (`customer_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `customer_payments_distributor_idx` ON `customer_payments` (`distributor_id`,`created_at`);