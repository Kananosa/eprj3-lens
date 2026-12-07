import { parseProject, ProjectParseError } from './parse.js';
import { buildModel } from './model.js';
import { diffModels } from './diff.js';

export { parseProject, ProjectParseError, buildModel, diffModels };
export { renderMarkdown, renderParseErrors } from './report.js';

export async function inspectProject(projectPath) {
  const project = await parseProject(projectPath);
  const model = buildModel(project);
  return {
    project: model.project,
    documents: model.documents,
    components: model.components,
    nets: model.nets,
    bom: model.bom,
  };
}

export async function diffProjects(oldPath, newPath) {
  const [oldProject, newProject] = await Promise.all([
    parseProject(oldPath),
    parseProject(newPath),
  ]);
  return diffModels(buildModel(oldProject), buildModel(newProject));
}
