'use strict';

/**
 * Apaga o banco de dados local. Ao reiniciar o servidor, os dados de exemplo
 * são recriados automaticamente.
 *
 * Uso:
 *   npm run reset             (pede confirmação)
 *   npm run reset -- --force  (sem confirmação)
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');

async function main() {
  console.log('⚠️  Pare o servidor (Ctrl+C) antes de continuar.');
  if (!fs.existsSync(DATA_FILE)) {
    console.log(`Nenhum banco de dados encontrado em ${DATA_FILE}. Nada a fazer.`);
    return;
  }
  if (!process.argv.includes('--force')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((resolve) => {
      rl.question('Isso apagará TODOS os agendamentos, serviços e configurações. Digite SIM para continuar: ', resolve);
    });
    rl.close();
    if (answer.trim().toLowerCase() !== 'sim') {
      console.log('Operação cancelada.');
      return;
    }
  }
  fs.rmSync(DATA_FILE, { force: true });
  for (const suffix of ['.tmp']) {
    try { fs.rmSync(DATA_FILE + suffix, { force: true }); } catch (_) { /* ignora */ }
  }
  console.log('Banco de dados removido. Reinicie o servidor (npm start) para recriar os dados de exemplo.');
}

main().catch((err) => {
  console.error('Erro ao resetar:', err.message);
  process.exitCode = 1;
});
