import { onRequestPost as __api_ai_custom_text_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/ai/custom-text.ts"
import { onRequestPost as __api_ai_custom_tts_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/ai/custom-tts.ts"
import { onRequestGet as __api_ai_secrets_status_ts_onRequestGet } from "/Users/siomay/Qulas.Sin/functions/api/ai/secrets-status.ts"
import { onRequestPost as __api_gemini_generate_component_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/gemini/generate-component.ts"
import { onRequestPost as __api_gemini_generate_flow_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/gemini/generate-flow.ts"
import { onRequestPost as __api_gemini_generate_tour_choreography_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/gemini/generate-tour-choreography.ts"
import { onRequestPost as __api_gemini_generate_tour_script_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/gemini/generate-tour-script.ts"
import { onRequestPost as __api_gemini_tts_ts_onRequestPost } from "/Users/siomay/Qulas.Sin/functions/api/gemini/tts.ts"
import { onRequestGet as __api_health_ts_onRequestGet } from "/Users/siomay/Qulas.Sin/functions/api/health.ts"

export const routes = [
    {
      routePath: "/api/ai/custom-text",
      mountPath: "/api/ai",
      method: "POST",
      middlewares: [],
      modules: [__api_ai_custom_text_ts_onRequestPost],
    },
  {
      routePath: "/api/ai/custom-tts",
      mountPath: "/api/ai",
      method: "POST",
      middlewares: [],
      modules: [__api_ai_custom_tts_ts_onRequestPost],
    },
  {
      routePath: "/api/ai/secrets-status",
      mountPath: "/api/ai",
      method: "GET",
      middlewares: [],
      modules: [__api_ai_secrets_status_ts_onRequestGet],
    },
  {
      routePath: "/api/gemini/generate-component",
      mountPath: "/api/gemini",
      method: "POST",
      middlewares: [],
      modules: [__api_gemini_generate_component_ts_onRequestPost],
    },
  {
      routePath: "/api/gemini/generate-flow",
      mountPath: "/api/gemini",
      method: "POST",
      middlewares: [],
      modules: [__api_gemini_generate_flow_ts_onRequestPost],
    },
  {
      routePath: "/api/gemini/generate-tour-choreography",
      mountPath: "/api/gemini",
      method: "POST",
      middlewares: [],
      modules: [__api_gemini_generate_tour_choreography_ts_onRequestPost],
    },
  {
      routePath: "/api/gemini/generate-tour-script",
      mountPath: "/api/gemini",
      method: "POST",
      middlewares: [],
      modules: [__api_gemini_generate_tour_script_ts_onRequestPost],
    },
  {
      routePath: "/api/gemini/tts",
      mountPath: "/api/gemini",
      method: "POST",
      middlewares: [],
      modules: [__api_gemini_tts_ts_onRequestPost],
    },
  {
      routePath: "/api/health",
      mountPath: "/api",
      method: "GET",
      middlewares: [],
      modules: [__api_health_ts_onRequestGet],
    },
  ]