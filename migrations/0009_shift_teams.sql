ALTER TABLE `shifts` ADD `team_id` integer REFERENCES teams(id);--> statement-breakpoint
-- Every shift so far was for ambassadors.
UPDATE `shifts` SET `team_id` = (SELECT `id` FROM `teams` WHERE `name` = 'Ambassadors') WHERE `team_id` IS NULL;
