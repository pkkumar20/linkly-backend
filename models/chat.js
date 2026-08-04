const mongoose = require("mongoose");
const reactionSchema = new mongoose.Schema({
  reaction: { type: String, required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
});
const chatSchema = new mongoose.Schema({
  content: {
    type: String,
    required: function () {
      return this.chatType !== "label"; // Only required for regular messages
    },
  },
  sender: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: function () {
      return this.chatType !== "label"; // Only required for regular messages
    },
    default: null,
  },
  recievers: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  ],
  chatType: {
    type: String,
    default: "person",
    enum: [
      "person",
      "group",
      "channel",
      "video",
      "document",
      "image",
      "location",
      "label",
      "reply",
      "contact"
    ],
    required: true,
  },
  contactDetails: {
    name: {
      type: String, required: function () {
        return this.chatType === "contact";
      }
    },
    phoneNumber: {
      type: String, required: function () {
        return this.chatType === "contact";
      }
    },

    Id: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    color: {
      type: String, required: function () {
        return (this.chatType === "contact" && (this.contactDetails.Id == null || this.contactDetails.Id == undefined));
      },
      default: null
    },




  },
  time: { type: Date, default: Date.now, required: true, required: true },
  reactions: [reactionSchema],
  delivered: { type: Boolean, required: true },
  seenBy: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  forContact: { type: mongoose.Schema.Types.ObjectId, ref: "Contact" },
  systemMessage: {
    type: {
      type: String,
      enum: [
        "groupCreated",
        "memberAdded",
        "memberRemoved",
        "memberBlocked",
        "memberUnBlocked",
        "memberLeft",
        "groupJoinedByLink",
        "channelCreated",
        "channelJoined",
        "channelJoinedByLink",
        "channelMemberAdded",
        "channelMemberRemoved",
        "channelMemberBlocked",
        "channelMemberUnBlocked",
        "channelMemberLeft",
      ],
    },
    creatorId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  images: [
    {
      url: { type: String, required: true },
      name: { type: String },
      cloudinaryPublicId: { type: String, default: null },
    },
  ],
  videos: [
    {
      url: { type: String, required: true },
      name: { type: String },
      cloudinaryPublicId: { type: String, default: null },
    },
  ],
  documents: [
    {
      url: { type: String, required: true },
      name: { type: String },
      size: { type: Number },
      cloudinaryPublicId: { type: String, default: null },
    },
  ],
  caption: { type: String, default: "" },
  ForwardedDetails: {
    isForwarded: { type: Boolean, default: false },
    forwardedFrom: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    forwardedMessage: { type: mongoose.Schema.Types.ObjectId, ref: "Chat" },
  },
  replyDetails: {
    isReply: { type: Boolean, default: false },
    repliedMessage: { type: mongoose.Schema.Types.ObjectId, ref: "Chat" },
  },
  isDeleted: { type: Boolean, default: false },
  isUsedTo: {
    reply: { type: Boolean, default: false },
    forward: { type: Boolean, default: false },
    replyIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Chat" }],
    forwardIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Chat" }],
  },
  locationDetails: {
    type: {
      type: String,
      enum: ['Point'], // Must be 'Point'
      default: 'Point'
    },
    coordinates: {
      type: [Number], // [longitude, latitude]
      required: function () {
        return this.chatType === "location";
      }
    },
    address: {
      type: String,
      required: function () {
        return this.chatType === "location";
      }
    }
  },
}, { timestamps: true });
module.exports = mongoose.model("Chat", chatSchema);
