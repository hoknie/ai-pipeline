/** Invalidation only: subscribers must reread through their own authorization boundary. */
export interface ImprovementsPublishPort {
  changed(): void;
}
