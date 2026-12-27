import { evaluateTerritoryFunction, reconcileTerritoriesFunction } from '@/lib/inngest/functions/territory';
import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { generatePlanFunction } from "@/lib/inngest/functions/generatePlan";
import { adaptPlansWeeklyFunction } from "@/lib/inngest/functions/adaptPlans";
import { analyzeActivityFunction } from "@/lib/inngest/functions/analyzeActivity";
import { syncAllUsersFunction } from "@/lib/inngest/functions/syncAllUsers";
import { syncUserFunction } from '@/lib/inngest/functions/syncUser';
import {
  finalizeAwardsWeeklyFunction,
  finalizeAwardsMonthlyFunction,
} from "@/lib/inngest/functions/finalizeAwardsCron";

import { uploadRowingFunction } from '@/lib/inngest/functions/uploadRowing';
import { syncInstagramFunction } from '@/lib/inngest/functions/syncInstagram';

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    evaluateTerritoryFunction,
    reconcileTerritoriesFunction,
    syncInstagramFunction,
    generatePlanFunction,
    adaptPlansWeeklyFunction,
    analyzeActivityFunction,
    syncAllUsersFunction,
    syncUserFunction,
    uploadRowingFunction,
    finalizeAwardsWeeklyFunction,
    finalizeAwardsMonthlyFunction,
  ],
});
