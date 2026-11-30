// Implemented by the 3a contracts task: S3 keys for gold photos (bucket filesBucket(), written with putObject).
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const GOLD_PHOTO_MIME_TYPES = Object.keys(EXT);
export const GOLD_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

function ext(mime: string): string {
  const e = EXT[mime];
  if (!e) throw new RangeError(`Unsupported photo type: ${mime}`);
  return e;
}

/**
 * 'vault/appraisals/<appraisalId>/jewels/<jewelId>/<name>.<ext>'. addJewelPhoto names each photo by its content hash
 * (final review M2: a key of its own per photo, so two uploads at once never share one).
 */
export const jewelPhotoS3Key = (appraisalId: string, jewelId: string, name: string | number, mime: string): string =>
  `vault/appraisals/${appraisalId}/jewels/${jewelId}/${name}.${ext(mime)}`;

/** 'vault/gold-lots/<lotId>/reference/<n>.<ext>' — whole-lot reference photos taken at booking. */
export const goldLotPhotoS3Key = (lotId: string, n: number, mime: string): string => `vault/gold-lots/${lotId}/reference/${n}.${ext(mime)}`;
