import { z } from 'zod';

/** Stage 3b vehicle record of a bike / car loan (spec §1 decision: full vehicle record; track E). */
export const VEHICLE_STATUSES = ['WITH_CUSTOMER', 'REPOSSESSED', 'PARKED'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

/** vehicle_events.kind (append-only history). */
export const VEHICLE_EVENT_KINDS = ['RECORDED', 'DETAILS_CHANGED', 'STATUS_CHANGED', 'HYPOTHECATION_NOTED'] as const;
export type VehicleEventKind = (typeof VEHICLE_EVENT_KINDS)[number];

/** Registration numbers are compared without spaces / dashes, upper case: "TN 38 AB 1234" → TN38AB1234. */
export const normaliseRegNo = (v: string): string => v.replace(/[\s-]+/g, '').toUpperCase();
export const REG_NO_PATTERN = /^[A-Z0-9]{6,12}$/;

const text = (max: number) => z.string().trim().min(1, 'Required').max(max);

/** The vehicle details staff enter (track E validates and normalises). */
export const vehicleDetailsSchema = z.object({
  regNo: z.string().transform(normaliseRegNo).pipe(z.string().regex(REG_NO_PATTERN, 'Enter the registration number like TN 38 AB 1234')),
  make: text(60),
  model: text(60),
  year: z.number().int().min(1950, 'Enter the year it was made').max(2100),
  chassisNo: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,25}$/, 'Enter the chassis number'),
  engineNo: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{5,25}$/, 'Enter the engine number'),
  hypothecationNoted: z.boolean(),
  /** YYYY-MM-DD; the insurance document's expiry drives the reminder (Stage 2 document expiry). */
  insuranceExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  location: z.string().trim().max(200).nullable(),
}).strict();
export type VehicleDetails = z.output<typeof vehicleDetailsSchema>;
