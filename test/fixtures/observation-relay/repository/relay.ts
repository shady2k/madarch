/** A Station is the field instrument that submits an observation. */
export type Station = { readonly id: string };

/** A Station is also the receiving workspace where observations are reviewed. */
export type ReviewStation = { readonly queue: string };

/** A Reading is a measured value associated with its originating instrument. */
export type Reading = { readonly station: Station; readonly celsius: number };

export function forward(reading: Reading, destination: ReviewStation) {
  if (!Number.isFinite(reading.celsius)) throw new Error('A reading must have a finite temperature.');
  return { queue: destination.queue, instrument: reading.station.id, celsius: reading.celsius };
}
