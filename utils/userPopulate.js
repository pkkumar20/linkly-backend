// userPopulate.js

const userPopulateConfig = [
    {
        path: "contacts",
        populate: [
            {
                path: "members._id",
                select:
                    "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
            },
            {
                path: "admins",
                select:
                    "name lastName username profile fireBaseId phone lastSeen isOnline ",
            },
            {
                path: "removedMembers",
                select:
                    "name lastName username profile fireBaseId phone lastSeen isOnline ",
            },
            {
                path: "lastMessage",
                populate: [
                    {
                        path: "systemMessage.memberId",
                        select: "name lastName username profile fireBaseId",
                    },
                    {
                        path: "systemMessage.creatorId",
                        select: "name lastName username profile fireBaseId",
                    },
                    {
                        path: "replyDetails.repliedMessage",
                        select: "chatType content text images videos documents sender",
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
                        path: "contactDetails.Id",
                        select: "name lastName profile phone fireBaseId",
                    }
                ],
            },
        ],
    }, {
        path: "notifiaction",
        populate: [
            {
                path: "groupId",
                select:
                    "contactType details name",
            },
            {
                path: "userId",
                select:
                    "name lastName username profile fireBaseId phone lastSeen isOnline ",
            },
        ],
    }];

// Export the array so it can be imported elsewhere
module.exports = userPopulateConfig; 
