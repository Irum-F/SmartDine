import mongoose from 'mongoose';

export async function connectDb(uri, logger) {
  mongoose.set('strictQuery', true);
await mongoose.connect(config.MONGODB_URI, {
  maxPoolSize: 5, // 4 API tasks × 20 stays well under Atlas free tier's 500-connection limit
  serverSelectionTimeoutMS: 5000,
});
  logger.info('Connected to MongoDB');
}

export function dbReady() {
  return mongoose.connection.readyState === 1;
}