UPDATE `projects` SET `name` = 'No project' WHERE `id` = 'system:none' AND `name` = 'Bez projektu';
--> statement-breakpoint
UPDATE `projects` SET `name` = 'External' WHERE `id` = 'system:external' AND `name` = 'Zewnętrzne';
--> statement-breakpoint
UPDATE `projects` SET `name` = 'Audit' WHERE `id` = 'system:audit' AND `name` = 'Audyt';
--> statement-breakpoint
UPDATE `projects` SET `name` = 'Other' WHERE `id` = 'system:other' AND `name` = 'Inne';
