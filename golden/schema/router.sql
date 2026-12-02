CREATE TABLE combos (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL UNIQUE,
      models     TEXT NOT NULL DEFAULT '[]',
      createdAt  TEXT NOT NULL,
      updatedAt  TEXT NOT NULL
    );
