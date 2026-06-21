// userPopulate.js

const notificationPopulateConfig = [
    {
        path: "groupId",
        select:
            "contactType details name",
    },
    {
        path: "userId",
        select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
    }
];


// Export the array so it can be imported elsewhere
module.exports = notificationPopulateConfig; 
