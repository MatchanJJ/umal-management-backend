CREATE TABLE `team_members` (
	`team_id` integer NOT NULL,
	`member_id` integer NOT NULL,
	PRIMARY KEY(`team_id`, `member_id`),
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `team_members_member` ON `team_members` (`member_id`);--> statement-breakpoint
CREATE TABLE `teams` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text COLLATE NOCASE NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teams_name_unique` ON `teams` (`name`);--> statement-breakpoint
ALTER TABLE `access_requests` ADD `team_ids_json` text;--> statement-breakpoint
-- Seed the two teams UMAL has today; staff manage the list in Settings → Teams.
INSERT INTO `teams` (`name`, `active`, `created_at`) VALUES ('Ambassadors', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), ('Production', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));--> statement-breakpoint
-- Everyone who volunteered so far is an ambassador.
INSERT INTO `team_members` (`team_id`, `member_id`) SELECT (SELECT `id` FROM `teams` WHERE `name` = 'Ambassadors'), `id` FROM `members` WHERE `role` = 'member' AND `erased_at` IS NULL;--> statement-breakpoint
-- Pre-approved or pending member requests without a member row yet join Ambassadors when it's created.
UPDATE `access_requests` SET `team_ids_json` = json_array((SELECT `id` FROM `teams` WHERE `name` = 'Ambassadors')) WHERE `role` = 'member';
