const mongoose = require("mongoose");
const notifiaction = require("./notifiaction");

const userSchema = new mongoose.Schema({
  name: { type: String, default: null },
  lastName: { type: String, default: null },
  username: { type: String, default: null },
  bio: { type: String, default: null },
  phone: { type: String, required: true, unique: true },
  isProfileVerified: { type: Boolean, required: true, default: false },
  latestMessage: {
    messege: String,
    time: Date,
  },
  isOnline: { type: Boolean, default: false },
  lastSeen: { type: Date },
  profile: {
    type: {
      type: String,
      default: null,
      enum: ["image", "emoji", "initials", "ghost"],
    },
    imageUrl: { type: String, default: null },
    emoji: { type: String, default: null },
    initials: { type: String, default: null },
    bgColor: {
      type: String,
      default: null,
    },
  },
  unread: { type: Number, default: 0 },
  dob: { type: Date, default: null },
  doj: { type: Date, default: Date.now, required: true },
  fireBaseId: { type: String, required: true },
  contacts: [{ type: mongoose.Schema.Types.ObjectId, ref: "Contact" }],
  notifiaction: [{ type: mongoose.Schema.Types.ObjectId, ref: "Notification" }],
});

// 🔁 Pre-save middleware to validate only on upda

module.exports = mongoose.model("User", userSchema);
