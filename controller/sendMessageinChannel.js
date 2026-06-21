const User = require("../models/user");
const contact = require("../models/contact");
const chat = require("../models/chat");
const channelPopulateConfig = require("../utils/chanelPopulate");
const userPopulateConfig = require("../utils/userPopulate");
const chatPopulateConfig = require("../utils/chatPopulate");

// Export a function that receives socket, io, and other dependencies
const sendMessageInChannel = async (socket, io, onlineUsers, userId, data) => {
    try {
        const sender = await User.findOne({ fireBaseId: userId }).populate(userPopulateConfig);
        const Contact = await contact.findById(data.contactId).populate(channelPopulateConfig);
        // Extract member _id's
        const memberIds = Contact.members.map((member) => member._id).filter((member) => member._id.toString() !== sender._id.toString());
        const newMessage = await chat.create({
            chatType: "channel",
            sender: data.sender,
            content: data.content,
            delivered: false,
            recievers: memberIds,
            forContact: Contact._id,
            seenBy: [sender._id],
        });
        Contact.lastMessage = newMessage._id;
        Contact.lastMessageTime = newMessage.time;
        await Contact.save();
        const updated = await contact.findByIdAndUpdate(
            Contact._id,
            {
                $inc: {
                    "members.$[m].unread": 1,
                },
            },
            {
                arrayFilters: [
                    {
                        "m._id": { $in: memberIds },
                        "m._id": { $ne: sender._id },
                    },
                ],
                new: true,
            },
        ).populate(channelPopulateConfig);
        const latestSender = await User.findById(sender._id).populate(userPopulateConfig);
        const mesage = await chat.findById(newMessage._id).populate(chatPopulateConfig);
        io.to(userId).emit("messageCreted", mesage, {
            id: Contact._id,
        });
        io.to(userId).emit("userUpdated", latestSender);

        // Example: receivers = [{ fireBaseId: 'a' }, { fireBaseId: 'b' }, ...]
        for (const receiver of memberIds) {
            const latestRec = await User.findById(receiver).populate(userPopulateConfig);

            io.to(latestRec.fireBaseId).emit("userUpdated", latestRec);
            io.to(latestRec.fireBaseId).emit("channelUpdated", updated);
            io.to(latestRec.fireBaseId).emit("receiveMessage", mesage, {
                id: Contact._id,
            });
        }

        // After sending to all, mark message delivered once
        newMessage.delivered = true;
        await newMessage.save();
    } catch (error) {
        console.log("Error in sendMessegeInChanel:", error);
    }
};

module.exports = sendMessageInChannel;
