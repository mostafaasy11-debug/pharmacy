// @ts-check
import { getAll } from '../../data/db.js';
import { getSetting } from '../../data/repositories.js';
import { getEnrichedLibrary, getLasaIndex } from '../../services/databaseService.js';
import { getActiveSession } from '../../services/trainingService.js';
import { trState, cleanupTrainingObjectUrls } from './trainingState.js';
import { renderSummaryView } from './trainingSummary.js';
import { renderSessionView } from './trainingSession.js';
import { renderSetupView } from './trainingSetup.js';

/** Training tab: routes between summary, active session and setup screens. */
export async function renderTrainingView(onRerender) {
  const { items, classes } = await getEnrichedLibrary();
  const allBrandNames = Array.from(new Set(items.filter((i) => (i.category || 'drug') === trState.category).map((i) => i.brandName)));

  if (!trState.activeSession && !trState.lastSummary) {
    trState.activeSession = await getActiveSession();
  }

  if (trState.lastSummary) {
    cleanupTrainingObjectUrls();
    return renderSummaryView(onRerender);
  }
  if (trState.activeSession && trState.activeSession.status === 'active') {
    return renderSessionView(onRerender, allBrandNames, items);
  }
  cleanupTrainingObjectUrls();
  const [lasaIndex, mistakes, hideSuspectImages] = await Promise.all([
    getLasaIndex(items),
    getAll('mistakes'),
    getSetting('hideSuspectImages', true)
  ]);
  return renderSetupView(items, classes, onRerender, lasaIndex, hideSuspectImages, mistakes);
}
