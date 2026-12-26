CREATE TABLE `post_reports` (
	`reporter` text NOT NULL,
	`post` text NOT NULL,
	`created` integer NOT NULL,
	PRIMARY KEY(`reporter`, `post`),
	FOREIGN KEY (`reporter`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`post`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reported_post` ON `post_reports` (`post`);