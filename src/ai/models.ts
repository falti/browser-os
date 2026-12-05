/** One language model the system offers to install: a GGUF file on Hugging Face. */
export interface AiModel {
  /** Short and fixed: what the settings and the `ai` command name it by. */
  id: string;
  name: string;
  /** How many parameters, in words ("0.5 billion"). */
  parameters: string;
  /** Size of the download in bytes. */
  bytes: number;
  licence: string;
  /** One or two sentences on what it is good for. */
  summary: string;
  /** Where the file is downloaded from. Public, no account needed, served with CORS. */
  url: string;
}

const HF = 'https://huggingface.co/';

/**
 * The models that can be installed, smallest first. All are instruct (chat) models small
 * enough to run on the processor in WebAssembly; the bigger, the better at following a
 * request and the slower. A new one is an entry here, nothing else.
 */
export const MODELS: readonly AiModel[] = Object.freeze([
  {
    id: 'smollm2-135m',
    name: 'SmolLM2 135M Instruct',
    parameters: '135 million',
    bytes: 144_811_360,
    licence: 'Apache 2.0',
    summary: 'Smallest and fastest. Good for small talk; answers to real questions are mostly cheerful nonsense.',
    url: `${HF}bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q8_0.gguf`,
  },
  {
    id: 'smollm2-360m',
    name: 'SmolLM2 360M Instruct',
    parameters: '360 million',
    bytes: 270_590_880,
    licence: 'Apache 2.0',
    summary: 'The middle ground. Fair at short answers, weak at writing commands.',
    url: `${HF}bartowski/SmolLM2-360M-Instruct-GGUF/resolve/main/SmolLM2-360M-Instruct-Q4_K_M.gguf`,
  },
  {
    id: 'gemma3-270m',
    name: 'Gemma 3 270M Instruct',
    parameters: '270 million',
    bytes: 291_545_600,
    licence: 'Gemma Terms of Use',
    summary: "Google's smallest Gemma, made to be fine-tuned. Plain chat is modest.",
    url: `${HF}ggml-org/gemma-3-270m-it-GGUF/resolve/main/gemma-3-270m-it-Q8_0.gguf`,
  },
  {
    id: 'qwen2.5-0.5b',
    name: 'Qwen2.5 0.5B Instruct',
    parameters: '0.5 billion',
    bytes: 491_400_032,
    licence: 'Apache 2.0',
    summary: 'The best of these at following a request and writing short commands or code. A little slower.',
    url: `${HF}Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf`,
  },
]);

/** The model with this id (case-insensitive), or undefined. */
export const findModel = (id: string): AiModel | undefined => MODELS.find((m) => m.id === id.toLowerCase());

/** A download size in megabytes, the way the AI Models window and the `ai` command show it. */
export const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;
