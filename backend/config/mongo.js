
const { MongoClient } = require("mongodb");
const os = require("node:os");

let client = null;
let database = null;

async function connectMongoDB() {
  if (database) {
    return database;
  }

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME;

  if (!uri || !dbName) {
    throw new Error(
      "MONGODB_URI and MONGODB_DB_NAME must be configured"
    );
  }

  const newClient = new MongoClient(uri, {
    serverSelectionTimeoutMS: 10000,

    // Workaround for MongoDB driver 7.6+ client metadata
    // initialization issue inside Jest environments.
    ...(process.env.NODE_ENV === "test"
      ? { runtimeAdapters: { os } }
      : {}),
  });

  try {
    await newClient.connect();

    // Verify that MongoDB is reachable.
    await newClient.db("admin").command({ ping: 1 });

    client = newClient;
    database = client.db(dbName);

    console.log("MongoDB connected successfully");

    return database;
  } catch (error) {
    await newClient.close();
    throw error;
  }
}

function getMongoDB() {
  if (!database) {
    throw new Error("MongoDB is not connected");
  }

  return database;
}

function getMongoClient() {
  if (!client) {
    throw new Error("MongoDB is not connected");
  }
  return client;
}

async function closeMongoDB() {
  if (client) {
    await client.close();
    client = null;
    database = null;
  }
}

module.exports = {
  connectMongoDB,
  getMongoDB,
  getMongoClient,
  closeMongoDB,
};
