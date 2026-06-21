// chatPopulate.js
// Reusable populate config for a single Chat document.
// Use this with Chat.findById(...).populate(chatPopulateConfig)
// or chat.populate(chatPopulateConfig).

const chatPopulateConfig = [
    {
        path: "sender",
        select: "name lastName username profile fireBaseId",
    },
    {
        path: "systemMessage.creatorId",
        select: "name lastName username profile fireBaseId",
    },
    {
        path: "systemMessage.memberId",
        select: "name lastName username profile fireBaseId",
    },
    {
        path: "replyDetails.repliedMessage",
        select: "chatType content text images videos documents sender isDeleted",
        populate: {
            path: "sender",
            select: "name lastName profile fireBaseId",
        },
    },
    {
        path: "ForwardedDetails.forwardedFrom",
        select: "name lastName username profile fireBaseId",
    },
    {
        path: "reactions.user",
        select: "name lastName profile fireBaseId",
    },
    {
        path: "contactDetails.Id",
        select: "name lastName profile phone fireBaseId",
    },
];

module.exports = chatPopulateConfig;
