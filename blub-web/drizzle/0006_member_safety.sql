CREATE TABLE `member_blocks` (
	`owner` text NOT NULL,
	`target` text NOT NULL,
	PRIMARY KEY(`owner`, `target`),
	FOREIGN KEY (`owner`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `blocks_target` ON `member_blocks` (`target`,`owner`);--> statement-breakpoint
CREATE TABLE `reports` (
	`reporter` text NOT NULL,
	`member` text NOT NULL,
	`details` text NOT NULL,
	`created` integer NOT NULL,
	PRIMARY KEY(`reporter`, `member`),
	FOREIGN KEY (`reporter`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `request_limits` (
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`window` integer NOT NULL,
	`used` integer NOT NULL,
	PRIMARY KEY(`owner`, `kind`)
);
