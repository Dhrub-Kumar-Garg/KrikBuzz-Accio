import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  apiErrorResponseSchema,
  inningsSummariesResponseSchema,
  matchIdParamsSchema,
} from '@krikbuzz/shared';
import type { InningsSummaryStore } from './worker.js';

export function createSummaryRouter(summaryStore: InningsSummaryStore): Router {
  const router = Router();

  router.get('/:id/summaries', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const params = matchIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        res.status(400).json(apiErrorResponseSchema.parse({ error: 'Invalid match id' }));
        return;
      }

      const summaries = await summaryStore.listSummaries(params.data.id);
      if (summaries === null) {
        res.status(404).json(apiErrorResponseSchema.parse({ error: 'Match not found' }));
        return;
      }

      res.status(200).json(inningsSummariesResponseSchema.parse({ summaries }));
    })().catch(next);
  });

  return router;
}
