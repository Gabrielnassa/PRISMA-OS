-- Link do relatório: busca no Google e parcerias entram só quando a pessoa escolhe.
ALTER TABLE report_links ADD COLUMN include_growth boolean NOT NULL DEFAULT false;
