process.argv[1] = process.execPath;
const { main } = await import('./cli.js');
process.exitCode = await main(process.argv.slice(2));

export {};
