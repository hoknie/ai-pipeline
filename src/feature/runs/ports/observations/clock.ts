/** One clock epoch per daemon instance. Wall clocks must never be substituted. */
export interface ObservationClockPort {
  readonly epoch: string;
  now(): number;
}
