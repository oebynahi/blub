-- Release-preview uploads that never published remain private during upgrade.
INSERT OR IGNORE INTO media_cleanup(object) SELECT object FROM review_photos;
--> statement-breakpoint
DROP TABLE review_photos;
