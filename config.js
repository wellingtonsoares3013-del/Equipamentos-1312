/* Configuração – Equipamentos 1312 (app PRÓPRIO: não use o ID nem a nuvem das PDs).
   google_client_id: "ID do cliente" (OAuth, Aplicativo da Web) criado só para ESTE app. Não é senha.
   nuvem_url: endereço do App da Web do Apps Script deste app (termina em /exec). Também não é senha:
     a nuvem só atende quem entrou com o Google e está ATIVO = SIM na aba CADASTRO_APP.
   contato_admin: aparece na tela de pedido de acesso. */
'use strict';
const CONFIG = Object.freeze({
  google_client_id: '[COLE_AQUI_O_ID_DO_CLIENTE]',
  nuvem_url: '[COLE_AQUI_O_ENDERECO_EXEC]',
  contato_admin: 'Wellington Soares Santos Filho – Planejamento e Custos',
});
