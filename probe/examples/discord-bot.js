// Exemple : bot discord.js surveillé par Phénix.
const { Client, GatewayIntentBits } = require('discord.js');
const probe = require('../probe');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// 3 lignes pour brancher le bot au panel :
probe.init({ url: process.env.PHX_URL || 'ws://localhost:3000', token: process.env.PHX_TOKEN, client });

// Commandes tapées dans la console du panel (permission console.write requise).
probe.on('command', (cmd, reply) => {
  if (cmd === 'ping') return reply(`pong · ${client.ws.ping} ms`);
  if (cmd === 'guilds') return reply(client.guilds.cache.map((g) => g.name).join(', ') || 'aucun');
  reply(`Commande inconnue : ${cmd}`);
});

client.once('ready', () => console.log(`Connecté en tant que ${client.user.tag}`));
client.login(process.env.DISCORD_TOKEN);
