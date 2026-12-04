import { openProjectText } from '../utils/project-package.js';
import { calculateProjectAreasFromText, type ProjectAreaConfig } from './project-input.js';
import { executeShanghaiPropertyArea, inspectShanghaiPropertyArea } from './shanghai-property.js';
import { inspectPropertyModelEvidence } from './property-model-evidence.js';

export type { ProjectAreaConfig } from './project-input.js';

export function calculateProjectAreas(path: string, config: ProjectAreaConfig) {
  return calculateProjectAreasFromText(openProjectText(path), config);
}

export function calculateShanghaiPropertyProject(path: string, planText?: string) {
  return executeShanghaiPropertyArea(openProjectText(path), planText);
}

export function inspectShanghaiPropertyProject(path: string, planText?: string) {
  return inspectShanghaiPropertyArea(openProjectText(path), planText);
}

export function inspectPropertyModelProject(path: string) {
  return inspectPropertyModelEvidence(openProjectText(path));
}
