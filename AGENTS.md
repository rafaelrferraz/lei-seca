# Instruções Permanentes do Projeto — Lei Seca

## Autonomia
- Trabalhar com **autonomia total** dentro do escopo solicitado: inspecionar/editar arquivos, rodar testes (`node --check`, `node --test`, Playwright), aplicar migrações D1 preservando dados, fazer commit/push, deploy no Cloudflare Pages (`lei-seca`) e Cloudflare Workers (`lei-seca-api`), reiniciar/verificar `systemd` (`lei-seca-executor.service`) e validar em produção.
- **Não** interromper para apresentar planos extensos, pedir aprovações intermediárias ou delegar comandos que o agente consegue executar diretamente.
- Reutilizar os mecanismos de autenticação já existentes no servidor (`~/.config/cloudflare/`, `~/.cofre/cf-leiseca.gpg`), sem expor credenciais.

## Princípios Permanentes de Usabilidade (UX/UI)
- **Contexto antes da ação:** sempre selecionar/identificar a legislação ANTES de exibir ações de geração ou processamento.
- **Linguagem natural e compreensível:** não expor termos internos (D1, CLI, daemon, heartbeat, systemd, slug, ponte) na interface principal.
- **Configurações avançadas ocultas por padrão:** modelos de IA, esforço de raciocínio, limites de lote/caracteres e logs técnicos ficam em seções recolhidas (`<details>`).
- **Exibição progressiva dos controles:** mostrar controles conforme as escolhas do usuário (ex.: lista de artigos só quando escolher "Artigos específicos").
- **Nenhuma ação sem objeto claro:** desabilitar o botão de iniciar se nenhuma legislação estiver selecionada e exibir resumo claro da operação antes do botão.
- **Componentes compartilhados:** Lei Seca e Decorando usam os mesmos componentes visuais e motor de processamento, mantendo menus e tabelas separados.
- **Prioridade à jornada do usuário:** organizar telas pela sequência natural de uso, nunca pela arquitetura interna do código.
