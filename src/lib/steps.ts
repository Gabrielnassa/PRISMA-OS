/** Um passo de uma lista de começo (da agência ou de um cliente). */
export interface Step {
  id: string;
  label: string;
  done: boolean;
  hint: string;
  href: string;
}
