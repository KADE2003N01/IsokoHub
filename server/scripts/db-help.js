// npm run db  -> lists the database commands
console.log(`
IsokoHub database commands (run inside server/)

  npm run db:check      Test the connection (read-only)
  npm run db:status     Which migrations are applied
  npm run db:deploy     Apply pending migrations (never deletes data)
  npm run db:new -- --name add_something
                        After editing schema.prisma: write a new migration, then run db:deploy
  npm run db:baseline   Mark 0_init as applied on a database that ALREADY has the tables
  npm run db:generate   Regenerate the Prisma client
  npm run db:studio     Browse the data in your browser
  npm run db:backup     Save a pg_dump to ../database/backups (read-only)
  npm run db:seed       Load demo data  ⚠ EMPTIES ALL TABLES FIRST — never on production
  npm run db:seed:nearby  Add the nearby-shops demo data
`);
