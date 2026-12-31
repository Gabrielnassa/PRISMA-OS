/** Executado uma vez quando o servidor liga, antes de atender a primeira página. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { prepareDatabase } = await import("./server/ops/startup");
  await prepareDatabase();
}
