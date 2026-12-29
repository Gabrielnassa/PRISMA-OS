/** Código pronto para colar na página de destino: formulário, contagem de visita e repasse dos UTMs. */
export interface SnippetInput {
  leadUrl: string;
  visitUrl: string;
  ctaText: string;
  consentText: string;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Dentro de <script>, "<" vira escape para um texto nunca fechar a tag. */
const js = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");

export function formSnippet({ leadUrl, ctaText, consentText }: SnippetInput): string {
  return `<form id="prisma-lead" method="post" action="${esc(leadUrl)}">
  <label>Nome <input name="nome" autocomplete="name" required></label>
  <label>E-mail <input name="email" type="email" autocomplete="email" required></label>
  <label>Telefone <input name="telefone" type="tel" autocomplete="tel"></label>
  <!-- Armadilha para robôs: deixe escondida e vazia. -->
  <input name="empresa_site" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">
  <label><input name="consentimento" type="checkbox" value="sim" required> ${esc(consentText || "Aceito receber contato sobre este assunto.")}</label>
  <button type="submit">${esc(ctaText || "Enviar")}</button>
</form>`;
}

/** Conta uma visita por sessão do navegador e leva os UTMs do link para o formulário. */
export function visitSnippet({ visitUrl }: SnippetInput): string {
  return `<script>
(function () {
  var s = window.sessionStorage;
  var visita = "prisma_visita:" + location.pathname;
  try {
    if (!s.getItem(visita)) {
      s.setItem(visita, "1");
      fetch(${js(visitUrl)}, { method: "POST", keepalive: true }).catch(function () {});
    }
    if (/[?&]utm_/.test(location.search)) s.setItem("prisma_utm", location.search);
    var form = document.getElementById("prisma-lead");
    new URLSearchParams(s.getItem("prisma_utm") || "").forEach(function (valor, nome) {
      if (!form || nome.indexOf("utm_") !== 0) return;
      var campo = document.createElement("input");
      campo.type = "hidden";
      campo.name = nome;
      campo.value = valor;
      form.appendChild(campo);
    });
  } catch (e) {}
})();
</script>`;
}

export function jsonExample({ leadUrl }: SnippetInput): string {
  return `curl -X POST '${leadUrl.replace(/'/g, "")}' \\
  -H 'Content-Type: application/json' \\
  -H 'Idempotency-Key: envio-123' \\
  -d '{"nome":"Ana","email":"ana@exemplo.com","telefone":"11988887777","utm_source":"google","utm_medium":"cpc","utm_campaign":"verao","consentimento":"sim"}'`;
}
