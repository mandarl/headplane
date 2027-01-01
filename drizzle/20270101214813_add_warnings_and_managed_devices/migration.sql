CREATE TABLE `dismissed_warnings` (
	`key` text PRIMARY KEY NOT NULL,
	`dismissed_by` text,
	`dismissed_at` integer
);
--> statement-breakpoint
CREATE TABLE `managed_devices` (
	`node_key` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`device_class` text NOT NULL,
	`paired_by` text,
	`paired_at` integer
);
