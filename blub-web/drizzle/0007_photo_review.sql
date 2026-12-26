CREATE TABLE `media_cleanup` (
	`object` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `review_photos` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`slot` text,
	`caption` text NOT NULL,
	`object` text NOT NULL,
	`created` integer NOT NULL,
	FOREIGN KEY (`owner`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_slot` ON `review_photos` (`owner`,`slot`);--> statement-breakpoint
CREATE INDEX `review_created` ON `review_photos` (`created`);
--> statement-breakpoint
CREATE TRIGGER cleanup_post AFTER DELETE ON posts BEGIN
  INSERT OR IGNORE INTO media_cleanup VALUES (OLD.photo);
END;
--> statement-breakpoint
CREATE TRIGGER cleanup_highlight AFTER DELETE ON highlights BEGIN
  INSERT OR IGNORE INTO media_cleanup VALUES ('highlights/' || OLD.id);
END;
--> statement-breakpoint
CREATE TRIGGER cleanup_replaced_highlight AFTER UPDATE OF id ON highlights WHEN NEW.id <> OLD.id BEGIN
  INSERT OR IGNORE INTO media_cleanup VALUES ('highlights/' || OLD.id);
END;
--> statement-breakpoint
CREATE TRIGGER cleanup_avatar AFTER UPDATE OF avatar ON users WHEN OLD.avatar IS NOT NULL AND NEW.avatar IS NOT OLD.avatar BEGIN
  INSERT OR IGNORE INTO media_cleanup VALUES ('avatars/' || OLD.avatar);
END;
--> statement-breakpoint
CREATE TRIGGER cleanup_deleted_avatar AFTER DELETE ON users WHEN OLD.avatar IS NOT NULL BEGIN
  INSERT OR IGNORE INTO media_cleanup VALUES ('avatars/' || OLD.avatar);
END;
