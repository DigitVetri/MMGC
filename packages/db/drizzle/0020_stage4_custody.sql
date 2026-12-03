-- Stage 4 (gold custody) contracts — drizzle-kit generated DDL (plan §3.1). The hand-written guards, grants, seeds and
-- backfill are in 0021_stage4_guards.sql. One hand edit: CHECK gold_lots_location_row moved to 0021, after the backfill
-- gives every existing 3a lot its branch COUNTER (it would fail here over 3a rows with location COUNTER and no row id).
CREATE TYPE "public"."custody_location_kind" AS ENUM('COUNTER', 'LOCKER', 'INSTITUTION');--> statement-breakpoint
CREATE TYPE "public"."audit_item_result" AS ENUM('MATCH', 'MISMATCH', 'MISSING');--> statement-breakpoint
CREATE TYPE "public"."custody_event_kind" AS ENUM('INTAKE', 'OPENING', 'HANDOVER', 'AUDIT_WEIGH', 'VERIFICATION_WEIGH', 'RELEASE_TO_CUSTOMER', 'COLLECTION');--> statement-breakpoint
CREATE TYPE "public"."custody_party_kind" AS ENUM('LOCATION', 'STAFF', 'CUSTOMER', 'INSTITUTION', 'EXTERNAL_LENDER');--> statement-breakpoint
CREATE TYPE "public"."custody_weight_source" AS ENUM('SCALE', 'APPRAISAL');--> statement-breakpoint
CREATE TYPE "public"."freeze_cause" AS ENUM('WEIGHT_MISMATCH', 'PHOTO_MISMATCH', 'AUDIT_MISMATCH', 'AUDIT_MISSING', 'SYNC_CONFLICT', 'STAFF_FLAG');--> statement-breakpoint
CREATE TYPE "public"."geo_status" AS ENUM('OK', 'DENIED', 'UNAVAILABLE', 'NOT_REQUIRED');--> statement-breakpoint
CREATE TYPE "public"."handover_purpose" AS ENUM('TRANSFER', 'VERIFICATION', 'RETURN_TO_CUSTOMER', 'PLEDGE_DELIVERY', 'PLEDGE_COLLECTION', 'TAKEOVER_COLLECTION');--> statement-breakpoint
CREATE TYPE "public"."handover_status" AS ENUM('PENDING_RECEIPT', 'RECEIVED', 'RECEIVED_FROZEN', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."insurance_check_status" AS ENUM('OK', 'EXCEEDS_COVER', 'NO_POLICY', 'EXPIRING', 'NO_RATE', 'SETTING_NOT_SET');--> statement-breakpoint
CREATE TYPE "public"."insurance_check_trigger" AS ENUM('DAILY', 'PICKUP');--> statement-breakpoint
CREATE TYPE "public"."insurance_policy_status" AS ENUM('ACTIVE', 'WITHDRAWN');--> statement-breakpoint
CREATE TYPE "public"."insurance_scope" AS ENUM('LOCATIONS', 'IN_TRANSIT');--> statement-breakpoint
CREATE TYPE "public"."locker_audit_status" AS ENUM('SCHEDULED', 'IN_PROGRESS', 'AWAITING_COUNTERSIGN', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."lot_change_kind" AS ENUM('REFERENCE_CORRECTION', 'OPENING_REFERENCE', 'PART_RELEASE', 'CLOSURE_RELEASE', 'TO_STOCK', 'RENEWAL_REPOINT', 'PLEDGE_OUT', 'PLEDGE_RETURN');--> statement-breakpoint
CREATE TYPE "public"."offline_action_kind" AS ENUM('START_HANDOVER', 'RECEIVE_HANDOVER', 'CHECKPOINT');--> statement-breakpoint
CREATE TYPE "public"."offline_action_result" AS ENUM('APPLIED', 'CONFLICT', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."opening_status" AS ENUM('PENDING_CONFIRMATION', 'CONFIRMED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."transit_ping_kind" AS ENUM('DEPARTED', 'ARRIVED', 'PING');--> statement-breakpoint
CREATE TYPE "public"."unfreeze_decision" AS ENUM('APPROVE', 'REJECT');--> statement-breakpoint
CREATE TABLE "custody_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"kind" "custody_location_kind" NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custody_locations_branch_code" UNIQUE("branch_id","code"),
	CONSTRAINT "custody_locations_code" CHECK ("custody_locations"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
	CONSTRAINT "custody_locations_name" CHECK (length(trim("custody_locations"."name")) BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "custody_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lot_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" "custody_event_kind" NOT NULL,
	"handover_id" uuid,
	"audit_item_id" uuid,
	"offline_action_id" uuid,
	"from_kind" "custody_party_kind" NOT NULL,
	"from_location_id" uuid,
	"from_staff_id" uuid,
	"to_kind" "custody_party_kind" NOT NULL,
	"to_location_id" uuid,
	"to_staff_id" uuid,
	"weighed_gross_mg" integer NOT NULL,
	"weight_source" "custody_weight_source" NOT NULL,
	"reference_gross_mg" integer NOT NULL,
	"reference_net_mg" integer NOT NULL,
	"difference_mg" integer NOT NULL,
	"tolerance_mg" integer NOT NULL,
	"within_tolerance" boolean NOT NULL,
	"photo_keys" text[] NOT NULL,
	"photo_mismatch" boolean DEFAULT false NOT NULL,
	"photo_mismatch_note" text,
	"geo_status" "geo_status" DEFAULT 'NOT_REQUIRED' NOT NULL,
	"geo_lat" double precision,
	"geo_lng" double precision,
	"geo_accuracy_m" double precision,
	"geo_reason" text,
	"device_id" text,
	"device_recorded_at" timestamp with time zone,
	"offline" boolean DEFAULT false NOT NULL,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "custody_events_lot_seq" UNIQUE("lot_id","seq"),
	CONSTRAINT "custody_events_seq" CHECK ("custody_events"."seq" >= 1 AND ("custody_events"."seq" = 1) = ("custody_events"."kind" IN ('INTAKE', 'OPENING', 'COLLECTION'))),
	CONSTRAINT "custody_events_difference" CHECK ("custody_events"."difference_mg" = "custody_events"."weighed_gross_mg" - "custody_events"."reference_gross_mg"),
	CONSTRAINT "custody_events_tolerance" CHECK ("custody_events"."tolerance_mg" >= 0 AND "custody_events"."within_tolerance" = (abs("custody_events"."difference_mg") <= "custody_events"."tolerance_mg")),
	CONSTRAINT "custody_events_weights" CHECK ("custody_events"."weighed_gross_mg" > 0 AND "custody_events"."reference_net_mg" > 0 AND "custody_events"."reference_net_mg" <= "custody_events"."reference_gross_mg"),
	CONSTRAINT "custody_events_source" CHECK (("custody_events"."weight_source" = 'APPRAISAL') = ("custody_events"."kind" = 'INTAKE')),
	CONSTRAINT "custody_events_photos" CHECK (cardinality("custody_events"."photo_keys") >= 1),
	CONSTRAINT "custody_events_photo_mismatch" CHECK (NOT "custody_events"."photo_mismatch" OR length(trim(coalesce("custody_events"."photo_mismatch_note", ''))) > 0),
	CONSTRAINT "custody_events_from" CHECK (("custody_events"."from_kind" = 'LOCATION') = ("custody_events"."from_location_id" IS NOT NULL) AND ("custody_events"."from_kind" <> 'STAFF' OR "custody_events"."from_staff_id" IS NOT NULL)
      AND ("custody_events"."from_kind" IN ('LOCATION', 'STAFF') OR "custody_events"."from_staff_id" IS NULL)),
	CONSTRAINT "custody_events_to" CHECK ("custody_events"."to_kind" <> 'EXTERNAL_LENDER' AND ("custody_events"."to_kind" = 'LOCATION') = ("custody_events"."to_location_id" IS NOT NULL)
      AND ("custody_events"."to_kind" <> 'STAFF' OR "custody_events"."to_staff_id" IS NOT NULL) AND ("custody_events"."to_kind" IN ('LOCATION', 'STAFF') OR "custody_events"."to_staff_id" IS NULL)),
	CONSTRAINT "custody_events_two_people" CHECK ("custody_events"."handover_id" IS NULL OR "custody_events"."from_staff_id" IS DISTINCT FROM "custody_events"."to_staff_id"),
	CONSTRAINT "custody_events_links" CHECK (("custody_events"."kind" NOT IN ('HANDOVER', 'RELEASE_TO_CUSTOMER') OR "custody_events"."handover_id" IS NOT NULL)
      AND ("custody_events"."handover_id" IS NULL OR "custody_events"."kind" IN ('HANDOVER', 'VERIFICATION_WEIGH', 'RELEASE_TO_CUSTOMER', 'COLLECTION'))
      AND (("custody_events"."kind" = 'AUDIT_WEIGH') = ("custody_events"."audit_item_id" IS NOT NULL))),
	CONSTRAINT "custody_events_no_move" CHECK (NOT ("custody_events"."kind" = 'AUDIT_WEIGH' OR ("custody_events"."kind" = 'VERIFICATION_WEIGH' AND "custody_events"."handover_id" IS NULL))
      OR ("custody_events"."from_kind" = "custody_events"."to_kind" AND "custody_events"."from_location_id" IS NOT DISTINCT FROM "custody_events"."to_location_id" AND "custody_events"."from_staff_id" IS NOT DISTINCT FROM "custody_events"."to_staff_id")),
	CONSTRAINT "custody_events_device" CHECK ("custody_events"."kind" = 'INTAKE' OR "custody_events"."device_id" IS NOT NULL),
	CONSTRAINT "custody_events_offline" CHECK (NOT "custody_events"."offline" OR ("custody_events"."offline_action_id" IS NOT NULL AND "custody_events"."device_recorded_at" IS NOT NULL)),
	CONSTRAINT "custody_events_geo" CHECK ((geo_status = 'OK') = (geo_lat IS NOT NULL AND geo_lng IS NOT NULL)),
	CONSTRAINT "custody_events_geo_range" CHECK ((geo_lat IS NULL OR geo_lat BETWEEN -90 AND 90) AND (geo_lng IS NULL OR geo_lng BETWEEN -180 AND 180))
);
--> statement-breakpoint
CREATE TABLE "custody_handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"lot_id" uuid NOT NULL,
	"purpose" "handover_purpose" NOT NULL,
	"from_kind" "custody_party_kind" NOT NULL,
	"from_location_id" uuid,
	"from_staff_id" uuid NOT NULL,
	"to_kind" "custody_party_kind" NOT NULL,
	"to_location_id" uuid,
	"to_staff_id" uuid,
	"to_role" "staff_role",
	"jewel_ids" uuid[],
	"giver_device_id" text NOT NULL,
	"start_geo_status" "geo_status" DEFAULT 'NOT_REQUIRED' NOT NULL,
	"start_geo_lat" double precision,
	"start_geo_lng" double precision,
	"start_geo_accuracy_m" double precision,
	"start_geo_reason" text,
	"giver_photo_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"reference_gross_mg" integer NOT NULL,
	"reference_net_mg" integer NOT NULL,
	"status" "handover_status" DEFAULT 'PENDING_RECEIPT' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_by" uuid,
	"received_device_id" text,
	"received_at" timestamp with time zone,
	"receive_event_id" uuid,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"client_action_id" uuid,
	"device_recorded_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "custody_handovers_ref_unique" UNIQUE("ref"),
	CONSTRAINT "custody_handovers_client_action_id_unique" UNIQUE("client_action_id"),
	CONSTRAINT "custody_handovers_ref" CHECK ("custody_handovers"."ref" ~ '^HO[0-9]{6,}$'),
	CONSTRAINT "custody_handovers_from" CHECK ("custody_handovers"."from_kind" IN ('LOCATION', 'STAFF') AND ("custody_handovers"."from_kind" = 'LOCATION') = ("custody_handovers"."from_location_id" IS NOT NULL)),
	CONSTRAINT "custody_handovers_to" CHECK ("custody_handovers"."to_kind" <> 'EXTERNAL_LENDER' AND ("custody_handovers"."to_kind" = 'LOCATION') = ("custody_handovers"."to_location_id" IS NOT NULL)
      AND ("custody_handovers"."to_kind" <> 'STAFF' OR "custody_handovers"."to_staff_id" IS NOT NULL) AND ("custody_handovers"."to_staff_id" IS NOT NULL OR "custody_handovers"."to_role" IS NOT NULL)),
	CONSTRAINT "custody_handovers_two_people" CHECK ("custody_handovers"."to_staff_id" IS DISTINCT FROM "custody_handovers"."from_staff_id" AND "custody_handovers"."received_by" IS DISTINCT FROM "custody_handovers"."from_staff_id"),
	CONSTRAINT "custody_handovers_two_devices" CHECK ("custody_handovers"."received_device_id" IS DISTINCT FROM "custody_handovers"."giver_device_id"),
	CONSTRAINT "custody_handovers_named_receiver" CHECK ("custody_handovers"."to_staff_id" IS NULL OR "custody_handovers"."received_by" IS NULL OR "custody_handovers"."received_by" = "custody_handovers"."to_staff_id"),
	CONSTRAINT "custody_handovers_device" CHECK (length("custody_handovers"."giver_device_id") BETWEEN 16 AND 64 AND ("custody_handovers"."received_device_id" IS NULL OR length("custody_handovers"."received_device_id") BETWEEN 16 AND 64)),
	CONSTRAINT "custody_handovers_reference" CHECK ("custody_handovers"."reference_net_mg" > 0 AND "custody_handovers"."reference_net_mg" <= "custody_handovers"."reference_gross_mg"),
	CONSTRAINT "custody_handovers_partial" CHECK ("custody_handovers"."jewel_ids" IS NULL OR ("custody_handovers"."purpose" = 'RETURN_TO_CUSTOMER' AND cardinality("custody_handovers"."jewel_ids") > 0)),
	CONSTRAINT "custody_handovers_state" CHECK (CASE "custody_handovers"."status"
      WHEN 'PENDING_RECEIPT' THEN "custody_handovers"."received_by" IS NULL AND "custody_handovers"."received_device_id" IS NULL AND "custody_handovers"."received_at" IS NULL AND "custody_handovers"."receive_event_id" IS NULL
        AND "custody_handovers"."cancelled_by" IS NULL AND "custody_handovers"."cancelled_at" IS NULL AND "custody_handovers"."cancel_reason" IS NULL
      WHEN 'CANCELLED' THEN "custody_handovers"."received_by" IS NULL AND "custody_handovers"."received_device_id" IS NULL AND "custody_handovers"."received_at" IS NULL AND "custody_handovers"."receive_event_id" IS NULL
        AND "custody_handovers"."cancelled_by" IS NOT NULL AND "custody_handovers"."cancelled_at" IS NOT NULL AND length(trim(coalesce("custody_handovers"."cancel_reason", ''))) > 0
      ELSE "custody_handovers"."received_by" IS NOT NULL AND "custody_handovers"."received_device_id" IS NOT NULL AND "custody_handovers"."received_at" IS NOT NULL AND "custody_handovers"."receive_event_id" IS NOT NULL
        AND "custody_handovers"."cancelled_by" IS NULL AND "custody_handovers"."cancelled_at" IS NULL AND "custody_handovers"."cancel_reason" IS NULL END),
	CONSTRAINT "custody_handovers_geo" CHECK ((start_geo_status = 'OK') = (start_geo_lat IS NOT NULL AND start_geo_lng IS NOT NULL)),
	CONSTRAINT "custody_handovers_geo_range" CHECK ((start_geo_lat IS NULL OR start_geo_lat BETWEEN -90 AND 90) AND (start_geo_lng IS NULL OR start_geo_lng BETWEEN -180 AND 180))
);
--> statement-breakpoint
CREATE TABLE "custody_offline_actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"kind" "offline_action_kind" NOT NULL,
	"lot_id" uuid,
	"payload" jsonb NOT NULL,
	"device_recorded_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" "offline_action_result" NOT NULL,
	"conflict_reason" text,
	"rejected_reason" text,
	"resulting_handover_id" uuid,
	"resulting_event_id" uuid,
	CONSTRAINT "custody_offline_actions_conflict" CHECK (("custody_offline_actions"."result" = 'CONFLICT') = ("custody_offline_actions"."conflict_reason" IS NOT NULL)),
	CONSTRAINT "custody_offline_actions_rejected" CHECK (("custody_offline_actions"."result" = 'REJECTED') = ("custody_offline_actions"."rejected_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "custody_sync_resolutions" (
	"offline_action_id" uuid PRIMARY KEY NOT NULL,
	"resolved_by" uuid NOT NULL,
	"note" text NOT NULL,
	"resolved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custody_sync_resolutions_note" CHECK (length(trim("custody_sync_resolutions"."note")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "custody_transit_pings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"lot_ids" uuid[] NOT NULL,
	"kind" "transit_ping_kind" NOT NULL,
	"geo_status" "geo_status" NOT NULL,
	"geo_lat" double precision,
	"geo_lng" double precision,
	"geo_accuracy_m" double precision,
	"geo_reason" text,
	"device_recorded_at" timestamp with time zone,
	"offline" boolean DEFAULT false NOT NULL,
	"offline_action_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custody_transit_pings_lots" CHECK (cardinality("custody_transit_pings"."lot_ids") >= 1),
	CONSTRAINT "custody_transit_pings_geo" CHECK ((geo_status = 'OK') = (geo_lat IS NOT NULL AND geo_lng IS NOT NULL)),
	CONSTRAINT "custody_transit_pings_geo_range" CHECK ((geo_lat IS NULL OR geo_lat BETWEEN -90 AND 90) AND (geo_lng IS NULL OR geo_lng BETWEEN -180 AND 180)),
	CONSTRAINT "custody_transit_pings_offline" CHECK (NOT "custody_transit_pings"."offline" OR ("custody_transit_pings"."offline_action_id" IS NOT NULL AND "custody_transit_pings"."device_recorded_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "gold_lot_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lot_id" uuid NOT NULL,
	"kind" "lot_change_kind" NOT NULL,
	"reference_gross_before_mg" integer,
	"reference_gross_after_mg" integer,
	"reference_net_before_mg" integer,
	"reference_net_after_mg" integer,
	"jewel_ids" uuid[],
	"reference_photo_keys_after" text[],
	"owner_kind_before" "gold_lot_owner_kind",
	"owner_kind_after" "gold_lot_owner_kind",
	"status_before" "gold_lot_status",
	"status_after" "gold_lot_status",
	"loan_from_id" uuid,
	"loan_to_id" uuid,
	"request_id" uuid,
	"unfreeze_request_id" uuid,
	"reason" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"confirmed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "gold_lot_changes_reason" CHECK (length(trim("gold_lot_changes"."reason")) > 0),
	CONSTRAINT "gold_lot_changes_pairs" CHECK (("gold_lot_changes"."reference_gross_before_mg" IS NULL) = ("gold_lot_changes"."reference_gross_after_mg" IS NULL)
      AND ("gold_lot_changes"."reference_net_before_mg" IS NULL) = ("gold_lot_changes"."reference_net_after_mg" IS NULL)
      AND ("gold_lot_changes"."reference_gross_after_mg" IS NULL) = ("gold_lot_changes"."reference_net_after_mg" IS NULL)
      AND ("gold_lot_changes"."owner_kind_before" IS NULL) = ("gold_lot_changes"."owner_kind_after" IS NULL) AND ("gold_lot_changes"."status_before" IS NULL) = ("gold_lot_changes"."status_after" IS NULL)),
	CONSTRAINT "gold_lot_changes_after_weights" CHECK ("gold_lot_changes"."reference_gross_after_mg" IS NULL OR "gold_lot_changes"."status_after" IS NOT DISTINCT FROM 'RELEASED'
      OR ("gold_lot_changes"."reference_net_after_mg" > 0 AND "gold_lot_changes"."reference_net_after_mg" <= "gold_lot_changes"."reference_gross_after_mg")),
	CONSTRAINT "gold_lot_changes_correction" CHECK ("gold_lot_changes"."kind" <> 'REFERENCE_CORRECTION' OR ("gold_lot_changes"."confirmed_by" IS NOT NULL AND "gold_lot_changes"."confirmed_by" <> "gold_lot_changes"."recorded_by"
      AND "gold_lot_changes"."unfreeze_request_id" IS NOT NULL AND "gold_lot_changes"."reference_gross_after_mg" IS NOT NULL)),
	CONSTRAINT "gold_lot_changes_two_people" CHECK ("gold_lot_changes"."confirmed_by" IS NULL OR "gold_lot_changes"."confirmed_by" <> "gold_lot_changes"."recorded_by"),
	CONSTRAINT "gold_lot_changes_repoint" CHECK ("gold_lot_changes"."kind" <> 'RENEWAL_REPOINT' OR ("gold_lot_changes"."loan_from_id" IS NOT NULL AND "gold_lot_changes"."loan_to_id" IS NOT NULL AND "gold_lot_changes"."loan_from_id" <> "gold_lot_changes"."loan_to_id")),
	CONSTRAINT "gold_lot_changes_photos" CHECK ("gold_lot_changes"."reference_photo_keys_after" IS NULL OR cardinality("gold_lot_changes"."reference_photo_keys_after") >= 1)
);
--> statement-breakpoint
CREATE TABLE "gold_lot_freezes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lot_id" uuid NOT NULL,
	"cause" "freeze_cause" NOT NULL,
	"event_id" uuid,
	"handover_id" uuid,
	"audit_item_id" uuid,
	"offline_action_id" uuid,
	"difference_mg" integer,
	"raised_by" uuid,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"verification_designated_by" uuid,
	"verification_designated_at" timestamp with time zone,
	"unfrozen_by_request_id" uuid,
	"unfrozen_at" timestamp with time zone,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "gold_lot_freezes_unfrozen" CHECK (("gold_lot_freezes"."unfrozen_at" IS NULL) = ("gold_lot_freezes"."unfrozen_by_request_id" IS NULL)),
	CONSTRAINT "gold_lot_freezes_designated" CHECK (("gold_lot_freezes"."verification_designated_by" IS NULL) = ("gold_lot_freezes"."verification_designated_at" IS NULL)),
	CONSTRAINT "gold_lot_freezes_cause" CHECK (CASE "gold_lot_freezes"."cause"
      WHEN 'WEIGHT_MISMATCH' THEN "gold_lot_freezes"."event_id" IS NOT NULL AND coalesce("gold_lot_freezes"."difference_mg", 0) <> 0
      WHEN 'AUDIT_MISMATCH' THEN "gold_lot_freezes"."event_id" IS NOT NULL AND "gold_lot_freezes"."audit_item_id" IS NOT NULL
      WHEN 'AUDIT_MISSING' THEN "gold_lot_freezes"."audit_item_id" IS NOT NULL AND "gold_lot_freezes"."event_id" IS NULL
      WHEN 'SYNC_CONFLICT' THEN "gold_lot_freezes"."offline_action_id" IS NOT NULL
      WHEN 'PHOTO_MISMATCH' THEN "gold_lot_freezes"."event_id" IS NOT NULL AND length(trim(coalesce("gold_lot_freezes"."note", ''))) > 0
      ELSE "gold_lot_freezes"."raised_by" IS NOT NULL AND length(trim(coalesce("gold_lot_freezes"."note", ''))) > 0 END)
);
--> statement-breakpoint
CREATE TABLE "gold_lot_opening_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"opening_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"purity_ppt" integer NOT NULL,
	"gross_mg" integer NOT NULL,
	"net_mg" integer NOT NULL,
	"jewel_count" integer NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gold_lot_opening_lines_line" UNIQUE("opening_id","line_no"),
	CONSTRAINT "gold_lot_opening_lines_purity" UNIQUE("opening_id","purity_ppt"),
	CONSTRAINT "gold_lot_opening_lines_values" CHECK ("gold_lot_opening_lines"."line_no" >= 1 AND "gold_lot_opening_lines"."purity_ppt" BETWEEN 1 AND 999 AND "gold_lot_opening_lines"."net_mg" > 0 AND "gold_lot_opening_lines"."net_mg" <= "gold_lot_opening_lines"."gross_mg"
      AND "gold_lot_opening_lines"."jewel_count" >= 1 AND length(trim("gold_lot_opening_lines"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "gold_lot_openings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "opening_status" DEFAULT 'PENDING_CONFIRMATION' NOT NULL,
	"gross_mg" integer NOT NULL,
	"net_mg" integer NOT NULL,
	"jewel_count" integer NOT NULL,
	"photo_keys" text[] NOT NULL,
	"sheet_gross_mg" integer,
	"sheet_net_mg" integer,
	"registered_by" uuid NOT NULL,
	"registered_device_id" text NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_device_id" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"lot_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "gold_lot_openings_weights" CHECK ("gold_lot_openings"."net_mg" > 0 AND "gold_lot_openings"."net_mg" <= "gold_lot_openings"."gross_mg" AND "gold_lot_openings"."jewel_count" >= 1
      AND ("gold_lot_openings"."sheet_net_mg" IS NULL OR "gold_lot_openings"."sheet_net_mg" > 0) AND ("gold_lot_openings"."sheet_gross_mg" IS NULL OR "gold_lot_openings"."sheet_gross_mg" > 0)),
	CONSTRAINT "gold_lot_openings_photos" CHECK (cardinality("gold_lot_openings"."photo_keys") >= 1),
	CONSTRAINT "gold_lot_openings_two_people" CHECK ("gold_lot_openings"."decided_by" IS DISTINCT FROM "gold_lot_openings"."registered_by" AND "gold_lot_openings"."decided_device_id" IS DISTINCT FROM "gold_lot_openings"."registered_device_id"),
	CONSTRAINT "gold_lot_openings_state" CHECK (CASE "gold_lot_openings"."status"
      WHEN 'PENDING_CONFIRMATION' THEN "gold_lot_openings"."decided_by" IS NULL AND "gold_lot_openings"."decided_at" IS NULL AND "gold_lot_openings"."decided_device_id" IS NULL AND "gold_lot_openings"."lot_id" IS NULL
      WHEN 'CONFIRMED' THEN "gold_lot_openings"."decided_by" IS NOT NULL AND "gold_lot_openings"."decided_at" IS NOT NULL AND "gold_lot_openings"."decided_device_id" IS NOT NULL AND "gold_lot_openings"."lot_id" IS NOT NULL
      ELSE "gold_lot_openings"."decided_by" IS NOT NULL AND "gold_lot_openings"."decided_at" IS NOT NULL AND "gold_lot_openings"."decided_device_id" IS NOT NULL AND "gold_lot_openings"."lot_id" IS NULL
        AND length(trim(coalesce("gold_lot_openings"."decision_note", ''))) > 0 END)
);
--> statement-breakpoint
CREATE TABLE "gold_lot_unfreeze_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"freeze_id" uuid NOT NULL,
	"proposed_by" uuid NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"investigation_note" text NOT NULL,
	"verification_event_id" uuid NOT NULL,
	"proposed_reference_gross_mg" integer,
	"proposed_reference_net_mg" integer,
	"proposed_reference_photo_keys" text[],
	"reference_correction_reason" text,
	"decided_by" uuid,
	"decision" "unfreeze_decision",
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"decided_txid" "xid8",
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "gold_lot_unfreeze_requests_two_people" CHECK ("gold_lot_unfreeze_requests"."decided_by" IS DISTINCT FROM "gold_lot_unfreeze_requests"."proposed_by"),
	CONSTRAINT "gold_lot_unfreeze_requests_note" CHECK (length(trim("gold_lot_unfreeze_requests"."investigation_note")) >= 10),
	CONSTRAINT "gold_lot_unfreeze_requests_decided" CHECK (("gold_lot_unfreeze_requests"."decision" IS NULL) = ("gold_lot_unfreeze_requests"."decided_by" IS NULL) AND ("gold_lot_unfreeze_requests"."decision" IS NULL) = ("gold_lot_unfreeze_requests"."decided_at" IS NULL)),
	CONSTRAINT "gold_lot_unfreeze_requests_reject_note" CHECK ("gold_lot_unfreeze_requests"."decision" IS DISTINCT FROM 'REJECT' OR length(trim(coalesce("gold_lot_unfreeze_requests"."decision_note", ''))) > 0),
	CONSTRAINT "gold_lot_unfreeze_requests_correction" CHECK (("gold_lot_unfreeze_requests"."proposed_reference_gross_mg" IS NULL) = ("gold_lot_unfreeze_requests"."proposed_reference_net_mg" IS NULL)
      AND ("gold_lot_unfreeze_requests"."proposed_reference_gross_mg" IS NULL) = ("gold_lot_unfreeze_requests"."proposed_reference_photo_keys" IS NULL)
      AND ("gold_lot_unfreeze_requests"."proposed_reference_gross_mg" IS NULL) = ("gold_lot_unfreeze_requests"."reference_correction_reason" IS NULL)
      AND ("gold_lot_unfreeze_requests"."proposed_reference_gross_mg" IS NULL OR ("gold_lot_unfreeze_requests"."proposed_reference_net_mg" > 0 AND "gold_lot_unfreeze_requests"."proposed_reference_net_mg" <= "gold_lot_unfreeze_requests"."proposed_reference_gross_mg"
        AND cardinality("gold_lot_unfreeze_requests"."proposed_reference_photo_keys") >= 1 AND length(trim("gold_lot_unfreeze_requests"."reference_correction_reason")) > 0))),
	CONSTRAINT "gold_lot_unfreeze_requests_correction_note" CHECK ("gold_lot_unfreeze_requests"."proposed_reference_gross_mg" IS NULL OR "gold_lot_unfreeze_requests"."decision" IS DISTINCT FROM 'APPROVE'
      OR length(trim(coalesce("gold_lot_unfreeze_requests"."decision_note", ''))) > 0)
);
--> statement-breakpoint
CREATE TABLE "insurance_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"check_date" date NOT NULL,
	"scope" "insurance_scope" NOT NULL,
	"coverage_key" text NOT NULL,
	"trigger_kind" "insurance_check_trigger" NOT NULL,
	"trigger_ref" text,
	"policy_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"held_net_mg" bigint NOT NULL,
	"held_value_paise" bigint,
	"rate_date" date,
	"cover_paise" bigint,
	"status" "insurance_check_status" NOT NULL,
	"valuation_basis" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "insurance_checks_values" CHECK ("insurance_checks"."held_net_mg" >= 0 AND ("insurance_checks"."held_value_paise" IS NULL OR "insurance_checks"."held_value_paise" >= 0)
      AND ("insurance_checks"."cover_paise" IS NULL OR "insurance_checks"."cover_paise" > 0)),
	CONSTRAINT "insurance_checks_trigger" CHECK (("insurance_checks"."trigger_kind" = 'PICKUP') = ("insurance_checks"."trigger_ref" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "insurance_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"insurer" text NOT NULL,
	"policy_no" text NOT NULL,
	"cover_paise" bigint NOT NULL,
	"scope" "insurance_scope" NOT NULL,
	"branch_id" uuid,
	"location_ids" uuid[],
	"valid_from" date NOT NULL,
	"valid_to" date NOT NULL,
	"file_key" text,
	"status" "insurance_policy_status" DEFAULT 'ACTIVE' NOT NULL,
	"replaces_policy_id" uuid,
	"withdrawn_by" uuid,
	"withdrawn_at" timestamp with time zone,
	"withdraw_reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "insurance_policies_cover" CHECK ("insurance_policies"."cover_paise" > 0),
	CONSTRAINT "insurance_policies_text" CHECK (length(trim("insurance_policies"."insurer")) > 0 AND length(trim("insurance_policies"."policy_no")) > 0),
	CONSTRAINT "insurance_policies_validity" CHECK ("insurance_policies"."valid_from" <= "insurance_policies"."valid_to"),
	CONSTRAINT "insurance_policies_scope" CHECK (("insurance_policies"."scope" = 'LOCATIONS') = ("insurance_policies"."location_ids" IS NOT NULL AND cardinality("insurance_policies"."location_ids") >= 1)),
	CONSTRAINT "insurance_policies_withdrawn" CHECK (("insurance_policies"."status" = 'WITHDRAWN') = ("insurance_policies"."withdrawn_by" IS NOT NULL AND "insurance_policies"."withdrawn_at" IS NOT NULL
      AND length(trim(coalesce("insurance_policies"."withdraw_reason", ''))) > 0))
);
--> statement-breakpoint
CREATE TABLE "locker_audit_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audit_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"result" "audit_item_result",
	"event_id" uuid,
	"note" text,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone,
	"countersigned_by" uuid,
	"countersigned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "locker_audit_items_audit_lot" UNIQUE("audit_id","lot_id"),
	CONSTRAINT "locker_audit_items_recorded" CHECK (("locker_audit_items"."result" IS NULL) = ("locker_audit_items"."recorded_by" IS NULL) AND ("locker_audit_items"."result" IS NULL) = ("locker_audit_items"."recorded_at" IS NULL)),
	CONSTRAINT "locker_audit_items_event" CHECK (("locker_audit_items"."result" IN ('MATCH', 'MISMATCH')) = ("locker_audit_items"."event_id" IS NOT NULL)),
	CONSTRAINT "locker_audit_items_missing_note" CHECK ("locker_audit_items"."result" IS DISTINCT FROM 'MISSING' OR length(trim(coalesce("locker_audit_items"."note", ''))) > 0),
	CONSTRAINT "locker_audit_items_countersigned" CHECK (("locker_audit_items"."countersigned_by" IS NULL) = ("locker_audit_items"."countersigned_at" IS NULL)
      AND ("locker_audit_items"."countersigned_by" IS NULL OR ("locker_audit_items"."result" IS NOT NULL AND "locker_audit_items"."countersigned_by" <> "locker_audit_items"."recorded_by")))
);
--> statement-breakpoint
CREATE TABLE "locker_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"period_key" text NOT NULL,
	"status" "locker_audit_status" DEFAULT 'SCHEDULED' NOT NULL,
	"sample_rule" jsonb NOT NULL,
	"seed_hash" text NOT NULL,
	"seed" text,
	"lots_in_scope" integer NOT NULL,
	"sample_size" integer NOT NULL,
	"window_from" timestamp with time zone NOT NULL,
	"window_to" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"started_by" uuid,
	"started_at" timestamp with time zone,
	"started_device_id" text,
	"second_person_id" uuid,
	"second_person_device_id" text,
	"countersigned_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "locker_audits_ref_unique" UNIQUE("ref"),
	CONSTRAINT "locker_audits_branch_period" UNIQUE("branch_id","period_key"),
	CONSTRAINT "locker_audits_ref" CHECK ("locker_audits"."ref" ~ '^AUD[0-9]{6,}$'),
	CONSTRAINT "locker_audits_period" CHECK ("locker_audits"."period_key" ~ '^[0-9]{4}-(W[0-9]{2}|[0-9]{2}|[0-9]{2}-[0-9]{2})$'),
	CONSTRAINT "locker_audits_seed_hash" CHECK (seed_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "locker_audits_seed" CHECK (("locker_audits"."seed" IS NULL OR "locker_audits"."status" IN ('COMPLETED', 'CANCELLED')) AND ("locker_audits"."status" <> 'COMPLETED' OR "locker_audits"."seed" IS NOT NULL)),
	CONSTRAINT "locker_audits_counts" CHECK ("locker_audits"."lots_in_scope" >= 0 AND "locker_audits"."sample_size" >= 0 AND "locker_audits"."sample_size" <= "locker_audits"."lots_in_scope"),
	CONSTRAINT "locker_audits_window" CHECK ("locker_audits"."window_from" < "locker_audits"."window_to" AND "locker_audits"."window_from" < "locker_audits"."due_at"),
	CONSTRAINT "locker_audits_two_people" CHECK (("locker_audits"."second_person_id" IS NULL OR "locker_audits"."second_person_id" IS DISTINCT FROM "locker_audits"."started_by")
      AND ("locker_audits"."second_person_device_id" IS NULL OR "locker_audits"."second_person_device_id" IS DISTINCT FROM "locker_audits"."started_device_id")),
	CONSTRAINT "locker_audits_started" CHECK (("locker_audits"."started_by" IS NULL) = ("locker_audits"."started_at" IS NULL) AND ("locker_audits"."started_by" IS NULL) = ("locker_audits"."started_device_id" IS NULL)
      AND ("locker_audits"."status" NOT IN ('IN_PROGRESS', 'AWAITING_COUNTERSIGN', 'COMPLETED') OR "locker_audits"."started_by" IS NOT NULL)),
	CONSTRAINT "locker_audits_completed" CHECK (("locker_audits"."status" = 'COMPLETED') = ("locker_audits"."completed_at" IS NOT NULL)
      AND ("locker_audits"."status" <> 'COMPLETED' OR ("locker_audits"."second_person_id" IS NOT NULL AND "locker_audits"."countersigned_at" IS NOT NULL))
      AND ("locker_audits"."second_person_id" IS NULL) = ("locker_audits"."countersigned_at" IS NULL) AND ("locker_audits"."second_person_id" IS NULL) = ("locker_audits"."second_person_device_id" IS NULL)),
	CONSTRAINT "locker_audits_cancelled" CHECK (("locker_audits"."status" = 'CANCELLED') = ("locker_audits"."cancelled_by" IS NOT NULL AND "locker_audits"."cancelled_at" IS NOT NULL
      AND length(trim(coalesce("locker_audits"."cancel_reason", ''))) > 0))
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "device_id" text;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD COLUMN "last_event_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "custody_locations" ADD CONSTRAINT "custody_locations_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_locations" ADD CONSTRAINT "custody_locations_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_handover_id_custody_handovers_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."custody_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_audit_item_id_locker_audit_items_id_fk" FOREIGN KEY ("audit_item_id") REFERENCES "public"."locker_audit_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_offline_action_id_custody_offline_actions_id_fk" FOREIGN KEY ("offline_action_id") REFERENCES "public"."custody_offline_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_from_location_id_custody_locations_id_fk" FOREIGN KEY ("from_location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_from_staff_id_staff_id_fk" FOREIGN KEY ("from_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_to_location_id_custody_locations_id_fk" FOREIGN KEY ("to_location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_to_staff_id_staff_id_fk" FOREIGN KEY ("to_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_from_location_id_custody_locations_id_fk" FOREIGN KEY ("from_location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_from_staff_id_staff_id_fk" FOREIGN KEY ("from_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_to_location_id_custody_locations_id_fk" FOREIGN KEY ("to_location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_to_staff_id_staff_id_fk" FOREIGN KEY ("to_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_received_by_staff_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_receive_event_id_custody_events_id_fk" FOREIGN KEY ("receive_event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_offline_actions" ADD CONSTRAINT "custody_offline_actions_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_offline_actions" ADD CONSTRAINT "custody_offline_actions_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_offline_actions" ADD CONSTRAINT "custody_offline_actions_resulting_handover_id_custody_handovers_id_fk" FOREIGN KEY ("resulting_handover_id") REFERENCES "public"."custody_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_offline_actions" ADD CONSTRAINT "custody_offline_actions_resulting_event_id_custody_events_id_fk" FOREIGN KEY ("resulting_event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_sync_resolutions" ADD CONSTRAINT "custody_sync_resolutions_offline_action_id_custody_offline_actions_id_fk" FOREIGN KEY ("offline_action_id") REFERENCES "public"."custody_offline_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_sync_resolutions" ADD CONSTRAINT "custody_sync_resolutions_resolved_by_staff_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_transit_pings" ADD CONSTRAINT "custody_transit_pings_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_transit_pings" ADD CONSTRAINT "custody_transit_pings_offline_action_id_custody_offline_actions_id_fk" FOREIGN KEY ("offline_action_id") REFERENCES "public"."custody_offline_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_loan_from_id_loans_id_fk" FOREIGN KEY ("loan_from_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_loan_to_id_loans_id_fk" FOREIGN KEY ("loan_to_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_unfreeze_request_id_gold_lot_unfreeze_requests_id_fk" FOREIGN KEY ("unfreeze_request_id") REFERENCES "public"."gold_lot_unfreeze_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_changes" ADD CONSTRAINT "gold_lot_changes_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_event_id_custody_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_handover_id_custody_handovers_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."custody_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_audit_item_id_locker_audit_items_id_fk" FOREIGN KEY ("audit_item_id") REFERENCES "public"."locker_audit_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_offline_action_id_custody_offline_actions_id_fk" FOREIGN KEY ("offline_action_id") REFERENCES "public"."custody_offline_actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_raised_by_staff_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_verification_designated_by_staff_id_fk" FOREIGN KEY ("verification_designated_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_freezes" ADD CONSTRAINT "gold_lot_freezes_unfrozen_by_request_id_gold_lot_unfreeze_requests_id_fk" FOREIGN KEY ("unfrozen_by_request_id") REFERENCES "public"."gold_lot_unfreeze_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_opening_lines" ADD CONSTRAINT "gold_lot_opening_lines_opening_id_gold_lot_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."gold_lot_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_openings" ADD CONSTRAINT "gold_lot_openings_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_openings" ADD CONSTRAINT "gold_lot_openings_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_openings" ADD CONSTRAINT "gold_lot_openings_registered_by_staff_id_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_openings" ADD CONSTRAINT "gold_lot_openings_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_openings" ADD CONSTRAINT "gold_lot_openings_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_unfreeze_requests" ADD CONSTRAINT "gold_lot_unfreeze_requests_freeze_id_gold_lot_freezes_id_fk" FOREIGN KEY ("freeze_id") REFERENCES "public"."gold_lot_freezes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_unfreeze_requests" ADD CONSTRAINT "gold_lot_unfreeze_requests_proposed_by_staff_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_unfreeze_requests" ADD CONSTRAINT "gold_lot_unfreeze_requests_verification_event_id_custody_events_id_fk" FOREIGN KEY ("verification_event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lot_unfreeze_requests" ADD CONSTRAINT "gold_lot_unfreeze_requests_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_replaces_policy_id_insurance_policies_id_fk" FOREIGN KEY ("replaces_policy_id") REFERENCES "public"."insurance_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_withdrawn_by_staff_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_audit_id_locker_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."locker_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_location_id_custody_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_event_id_custody_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_countersigned_by_staff_id_fk" FOREIGN KEY ("countersigned_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audits" ADD CONSTRAINT "locker_audits_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audits" ADD CONSTRAINT "locker_audits_started_by_staff_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audits" ADD CONSTRAINT "locker_audits_second_person_id_staff_id_fk" FOREIGN KEY ("second_person_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audits" ADD CONSTRAINT "locker_audits_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custody_locations_one_counter" ON "custody_locations" USING btree ("branch_id") WHERE "custody_locations"."kind" = 'COUNTER';--> statement-breakpoint
CREATE INDEX "custody_events_handover_idx" ON "custody_events" USING btree ("handover_id");--> statement-breakpoint
CREATE INDEX "custody_events_to_staff_idx" ON "custody_events" USING btree ("to_staff_id");--> statement-breakpoint
CREATE UNIQUE INDEX "custody_handovers_one_open_per_lot" ON "custody_handovers" USING btree ("lot_id") WHERE "custody_handovers"."status" = 'PENDING_RECEIPT';--> statement-breakpoint
CREATE INDEX "custody_handovers_to_idx" ON "custody_handovers" USING btree ("status","to_staff_id");--> statement-breakpoint
CREATE INDEX "custody_handovers_from_idx" ON "custody_handovers" USING btree ("from_staff_id","status");--> statement-breakpoint
CREATE INDEX "custody_offline_actions_staff_idx" ON "custody_offline_actions" USING btree ("staff_id","received_at");--> statement-breakpoint
CREATE INDEX "custody_offline_actions_conflicts_idx" ON "custody_offline_actions" USING btree ("result") WHERE "custody_offline_actions"."result" = 'CONFLICT';--> statement-breakpoint
CREATE INDEX "custody_transit_pings_staff_idx" ON "custody_transit_pings" USING btree ("staff_id","created_at");--> statement-breakpoint
CREATE INDEX "gold_lot_changes_lot_idx" ON "gold_lot_changes" USING btree ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gold_lot_freezes_one_open" ON "gold_lot_freezes" USING btree ("lot_id") WHERE "gold_lot_freezes"."unfrozen_at" IS NULL;--> statement-breakpoint
CREATE INDEX "gold_lot_freezes_lot_idx" ON "gold_lot_freezes" USING btree ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gold_lot_openings_one_live_per_loan" ON "gold_lot_openings" USING btree ("loan_id") WHERE "gold_lot_openings"."status" <> 'REJECTED';--> statement-breakpoint
CREATE UNIQUE INDEX "gold_lot_unfreeze_requests_one_open" ON "gold_lot_unfreeze_requests" USING btree ("freeze_id") WHERE "gold_lot_unfreeze_requests"."decision" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "insurance_checks_once" ON "insurance_checks" USING btree ("check_date","scope","coverage_key","trigger_kind",coalesce("trigger_ref", ''));--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_location_id_custody_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gold_lots_location_idx" ON "gold_lots" USING btree ("location_id");--> statement-breakpoint
CREATE INDEX "gold_lots_holder_idx" ON "gold_lots" USING btree ("holder_staff_id");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_device_id" CHECK ("sessions"."device_id" IS NULL OR "sessions"."device_id" ~ '^[A-Za-z0-9_-]{16,64}$');--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_staff_holder" CHECK ("gold_lots"."location" <> 'STAFF' OR "gold_lots"."holder_staff_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_not_in_transit" CHECK ("gold_lots"."status" <> 'IN_TRANSIT');--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_last_event_seq" CHECK ("gold_lots"."last_event_seq" >= 0);
