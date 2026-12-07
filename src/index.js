import { parseProject, ProjectParseError } from './parse.js';
import { buildModel } from './model.js';
import { diffModels } from './diff.js';
import { extractBoard } from './board.js';
import {
  applyVerification, normalizeVerification, crossCheckNets, crossCheckBom, parseBomCsv,
} from './verify.js';

export { parseProject, ProjectParseError, buildModel, diffModels };
export {
  applyVerification, normalizeVerification, crossCheckNets, crossCheckBom, parseBomCsv,
};
export {
  collectVerification, collectWithExports, collectSingle, discoverCurrentProject, extractEpruFromEpro2, ensureMcpReachable,
} from './collect.js';
export { renderMarkdown, renderParseErrors } from './report.js';
export { renderHtml } from './html.js';
export { extractBoard } from './board.js';
export { createGuiServer, startGui } from './gui.js';

export async function inspectProject(projectPath) {
  const project = await parseProject(projectPath);
  const model = buildModel(project);
  return {
    project: model.project,
    documents: model.documents,
    components: model.components,
    nets: model.nets,
    schPinNets: model.schPinNets,
    schPinUncertain: model.schPinUncertain,
    bom: model.bom,
  };
}

export async function diffProjects(oldPath, newPath, options = {}) {
  const [oldProject, newProject] = await Promise.all([
    parseProject(oldPath),
    parseProject(newPath),
  ]);
  const oldModel = buildModel(oldProject);
  const newModel = buildModel(newProject);
  const result = diffModels(oldModel, newModel);
  result.board = {
    old: extractBoard(oldProject, oldModel),
    new: extractBoard(newProject, newModel),
  };
  if (options.verification) applyVerification(result, options.verification);
  return result;
}
export { defaultConfig, parseConfig, findConfig, saveConfig, saveBaseline, loadBaselineVerification } from './config.js';
export { resolveGitDiffArgs, resolveGitReview, projectCandidates, WORKTREE } from './git.js';
