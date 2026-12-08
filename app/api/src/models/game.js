import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// One answer choice. "key" is what phones send back when they answer.
const optionSchema = new mongoose.Schema({ key: String, label: String }, { _id: false });

const roundSchema = new mongoose.Schema(
  {
    prompt: { type: String, required: true },
    options: { type: [optionSchema], default: [] },
    answer: { type: String, default: null }, // the right option's key; null for votes, where the majority wins
    ownerId: { type: ObjectId, ref: 'Player' }, // Who Ordered It?: the person who ordered this dish
    title: String, // Who Would…?: the title the most-voted person gets on the recap card
  },
  { _id: false }
);

const answerSchema = new mongoose.Schema(
  {
    playerId: { type: ObjectId, ref: 'Player', required: true },
    round: { type: Number, required: true },
    choice: { type: String, required: true },
    ms: { type: Number, required: true }, // how far into the round they answered, for the speed bonus
  },
  { _id: false }
);

const gameSchema = new mongoose.Schema(
  {
    restaurantId: { type: ObjectId, ref: 'Restaurant', required: true },
    sessionId: { type: ObjectId, ref: 'TableSession', required: true },
    type: { type: String, enum: ['trivia', 'price', 'who-ordered', 'vote'], required: true },
    startedBy: { type: ObjectId, ref: 'Player' },
    startsAt: { type: Date, required: true }, // when round 1 begins (after the countdown)
    endsAt: { type: Date, required: true },
    rounds: { type: [roundSchema], default: [] },
    answers: { type: [answerSchema], default: [] },
  },
  { timestamps: true, versionKey: false }
);

gameSchema.index({ sessionId: 1, endsAt: -1 });
gameSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 }); // removed after 30 days

export const Game = mongoose.model('Game', gameSchema);