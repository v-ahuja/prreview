// Runtime-independent model output contract shared by local and hosted adapters.
const string = { type: 'string' };
const assessment = { type: 'string', enum: ['low', 'medium', 'high'] };
export const walkthroughSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['anchor', 'slices', 'omittedFiles'],
  properties: {
    anchor: {
      type: 'object', additionalProperties: false,
      required: ['title', 'rule', 'explanation', 'file', 'excerpt'],
      properties: { title: string, rule: string, explanation: string, file: string, excerpt: string }
    },
    slices: {
      type: 'array', minItems: 1, maxItems: 30,
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'navLabel', 'takeaway', 'explanation', 'file', 'excerpt', 'next', 'risk', 'riskReason', 'importance', 'importanceReason', 'beats'],
        properties: { title: string, navLabel: string, takeaway: string, explanation: string, file: string, excerpt: string, next: string,
          risk: assessment, riskReason: string, importance: assessment, importanceReason: string,
          beats: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false,
            required: ['title', 'text', 'excerpt'], properties: { title: string, text: string, excerpt: string } } } }
      }
    },
    omittedFiles: {
      type: 'array', items: {
        type: 'object', additionalProperties: false,
        required: ['file', 'reason'], properties: { file: string, reason: string }
      }
    }
  }
};
