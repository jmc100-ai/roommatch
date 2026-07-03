/**
 * Gemini cost estimates for V2 city indexing (order-of-magnitude).
 * Calibrated from production: MX/London ~21 room photos/hotel at cap=8,
 * ~7.8 public photos/hotel at cap=12.
 */

const COST_PER_ROOM_CAPTION = Number(process.env.V2_COST_PER_CAPTION || "0.00045");
const COST_PER_PUBLIC_CLASSIFY = Number(process.env.V2_COST_PER_PUBLIC || "0.00012");
const COST_NEIGHBORHOODS = Number(process.env.V2_COST_NEIGHBORHOODS || "1.50");
const BATCH_DISCOUNT = Number(process.env.V2_BATCH_DISCOUNT || "0.5");

/** Empirical photos/hotel at default caps (from v2_room_inventory aggregates). */
const BASE_ROOM_PHOTOS_PER_HOTEL = 21.2;
const BASE_PUBLIC_PHOTOS_PER_HOTEL = 7.8;
const BASE_MAX_PHOTOS_PER_ROOM = 8;
const BASE_HOTEL_PUBLIC_CAP = 12;

/**
 * @param {object} p
 * @param {number} p.hotels — hotels to index
 * @param {number} p.maxPhotosPerRoom
 * @param {number} p.hotelPublicCap
 * @param {boolean} [p.batch]
 */
function estimateGeminiCost({
  hotels,
  maxPhotosPerRoom = BASE_MAX_PHOTOS_PER_ROOM,
  hotelPublicCap = BASE_HOTEL_PUBLIC_CAP,
  batch = false,
}) {
  const h = Math.max(0, Number(hotels) || 0);
  const roomScale = maxPhotosPerRoom / BASE_MAX_PHOTOS_PER_ROOM;
  const pubScale = hotelPublicCap / BASE_HOTEL_PUBLIC_CAP;
  const roomPhotos = h * BASE_ROOM_PHOTOS_PER_HOTEL * roomScale;
  const publicPhotos = h * BASE_PUBLIC_PHOTOS_PER_HOTEL * pubScale;
  const mult = batch ? BATCH_DISCOUNT : 1;
  const roomUsd = roomPhotos * COST_PER_ROOM_CAPTION * mult;
  const publicUsd = publicPhotos * COST_PER_PUBLIC_CLASSIFY * mult;
  const neighborhoodsUsd = COST_NEIGHBORHOODS;
  const totalUsd = roomUsd + publicUsd + neighborhoodsUsd;
  return {
    hotels: h,
    maxPhotosPerRoom,
    hotelPublicCap,
    estRoomPhotos: Math.round(roomPhotos),
    estPublicPhotos: Math.round(publicPhotos),
    roomUsd,
    publicUsd,
    neighborhoodsUsd,
    totalUsd,
    batch,
    onDemandTotalUsd: batch ? roomUsd / BATCH_DISCOUNT + publicUsd / BATCH_DISCOUNT + neighborhoodsUsd : totalUsd,
  };
}

function formatCostLine(est) {
  const tag = est.batch ? "batch (~50% off)" : "on-demand";
  return (
    `  Gemini est (${tag}): ~$${est.totalUsd.toFixed(2)} ` +
    `(room ~$${est.roomUsd.toFixed(2)} + public ~$${est.publicUsd.toFixed(2)} + nbhd ~$${est.neighborhoodsUsd.toFixed(2)}) ` +
    `| ~${est.estRoomPhotos.toLocaleString()} room + ~${est.estPublicPhotos.toLocaleString()} public photos`
  );
}

module.exports = {
  estimateGeminiCost,
  formatCostLine,
  COST_PER_ROOM_CAPTION,
  COST_PER_PUBLIC_CLASSIFY,
};
