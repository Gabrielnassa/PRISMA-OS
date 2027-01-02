-- A observação do pedido de aprovação só aparece no link do cliente quando quem
-- envia marca. As já gravadas ficam internas.
ALTER TABLE approvals ADD COLUMN note_for_client boolean NOT NULL DEFAULT false;
