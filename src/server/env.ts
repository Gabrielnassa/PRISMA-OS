import { z } from "zod";

/**
 * Configuração lida exclusivamente de variáveis de ambiente.
 * Segredos nunca são versionados: veja `.env.example`.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  APP_URL: z.string().url().optional(),
  SESSION_TTL_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .default(72),
  // Certificado do banco gerenciado (PEM ou base64). Veja db/connection.ts.
  DATABASE_CA_CERT: z.string().optional(),
  // Conexões por processo. Bancos gerenciados pequenos aceitam poucas (Supabase: use 5).
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  STORAGE_DRIVER: z.enum(["local", "supabase"]).default("local"),
  SUPABASE_URL: z.string().url().optional(),
  // Chave secreta do projeto (sb_secret_... ou service_role): só no servidor.
  SUPABASE_SECRET_KEY: z.string().trim().min(20).optional(),
  SUPABASE_BUCKET: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,62}$/)
    .default("prisma"),
  STORAGE_LOCAL_DIR: z.string().default("./storage"),
  // Cópia de segurança dos arquivos num segundo lugar: serviço compatível com S3 ou pasta de outro disco.
  BACKUP_S3_ENDPOINT: z.string().trim().url().startsWith("https://").optional(),
  BACKUP_S3_REGION: z.string().trim().min(1).default("auto"),
  BACKUP_S3_BUCKET: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9.-]{1,62}$/)
    .optional(),
  BACKUP_S3_KEY_ID: z.string().trim().min(1).optional(),
  BACKUP_S3_SECRET: z.string().trim().min(1).optional(),
  BACKUP_DIR: z.string().trim().min(1).optional(),
  MAX_UPLOAD_MB: z.coerce.number().min(1).max(200).default(15),
  AI_PROVIDER: z.enum(["anthropic", "openai", "gemini", "muse", "demo", "none"]).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_MODEL: z.string().min(1).default("claude-opus-5-5"),
  // Opcional: substitui o esforço definido por skill (ideias "low", textos e revisão "medium").
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  ANTHROPIC_FALLBACKS: z.enum(["default", "off"]).default("default"),
  // OpenAI (chave da API em platform.openai.com; a assinatura do ChatGPT não inclui API).
  OPENAI_API_KEY: z.string().min(1).optional(),
  OPENAI_MODEL: z.string().min(1).default("gpt-6.1-sol"),
  OPENAI_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  // Gemini (Google; chave em aistudio.google.com) e Muse (Meta; chave em dev.meta.ai).
  GEMINI_API_KEY: z.string().min(1).optional(),
  GEMINI_MODEL: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]+$/)
    .default("gemini-3.8-flash"),
  MUSE_API_KEY: z.string().min(1).optional(),
  MUSE_MODEL: z.string().min(1).default("muse-spark-1.3"),
  AI_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(180_000),
  GENERATION_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(10),
  // "processo": um worker sempre ligado (npm run worker). "agendado": o site processa a fila
  // quando chega trabalho e quando a hospedagem chama /api/tarefas (Hostinger sem VPS).
  WORKER_MODE: z.enum(["processo", "agendado"]).default("processo"),
  TASKS_SECRET: z.string().trim().min(32).optional(),
  // Código de uso único da tela de primeiro acesso (só vale enquanto não existe nenhuma agência).
  SETUP_CODE: z.string().trim().min(12).optional(),
  // Código de uso único para recuperar a senha pela tela, sem terminal. Curto demais conta como ausente.
  RECOVERY_CODE: z.string().trim().min(20).optional().catch(undefined),
  WORKER_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1_000),
  JOB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(600_000),
  // Instagram (API oficial da Meta, "Business Discovery"): consulta perfis comerciais pelo @.
  // Integração opcional: valores inválidos não derrubam o sistema; a tela de
  // Integrações explica o problema (veja integrations/instagram.ts).
  META_ACCESS_TOKEN: z.string().trim().optional(),
  META_IG_USER_ID: z.string().trim().optional(),
  META_GRAPH_VERSION: z
    .string()
    .trim()
    .regex(/^v\d+\.\d+$/)
    .catch("v23.0")
    .default("v23.0"),
  // API de Marketing da Meta (Campanhas). Versão própria: a das redes sociais não muda junto.
  META_ADS_VERSION: z
    .string()
    .trim()
    .regex(/^v\d+\.\d+$/)
    .catch("v27.0")
    .default("v27.0"),
  // Google Ads API (Campanhas).
  GOOGLE_ADS_VERSION: z
    .string()
    .trim()
    .regex(/^v\d+$/)
    .catch("v26")
    .default("v26"),
  // Google Drive (conta de serviço): importa fotos e vídeos da pasta de cada cliente.
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  // Limite por arquivo importado do Drive (vídeos costumam passar do limite de envio pela tela).
  DRIVE_IMPORT_MAX_MB: z.coerce.number().min(1).max(500).catch(100).default(100),
  // Chave mestra que criptografa as credenciais guardadas no banco (32+ caracteres aleatórios).
  APP_SECRET_KEY: z.string().trim().optional(),
  // Apps das redes sociais. Opcional: também podem ser cadastrados em Integrações
  // (ficam criptografados no banco). Quando definidos aqui, têm prioridade.
  META_APP_ID: z.string().trim().optional(),
  META_APP_SECRET: z.string().trim().optional(),
  TIKTOK_CLIENT_KEY: z.string().trim().optional(),
  TIKTOK_CLIENT_SECRET: z.string().trim().optional(),
  TIKTOK_ADS_APP_ID: z.string().trim().optional(),
  TIKTOK_ADS_APP_SECRET: z.string().trim().optional(),
  GOOGLE_OAUTH_CLIENT_ID: z.string().trim().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().trim().optional(),
  // Sites extras que podem receber o login de um assistente por MCP (separados por vírgula).
  MCP_REDIRECT_HOSTS: z.string().default(""),
  // Retenção de leads (LGPD): depois de tantos meses sem mudança, o lead que não
  // virou cliente é anonimizado pela limpeza periódica. Vazio: não anonimiza sozinho.
  LEAD_RETENTION_MONTHS: z.coerce.number().int().min(1).max(120).optional(),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    // Variáveis vazias (ex.: `AI_PROVIDER=` copiado do .env.example) valem como não definidas.
    const defined = Object.fromEntries(
      Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== ""),
    );
    const parsed = EnvSchema.safeParse(defined);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new Error(`Configuração inválida: ${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Usado pelos testes para recarregar a configuração após alterar process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
