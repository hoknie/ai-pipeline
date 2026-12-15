import { z } from 'zod';

export const progressObservationsSchema = z.object({ v: z.literal(1) }).strict();
